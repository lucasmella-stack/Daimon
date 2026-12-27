//! `daimon-traje`: calibra lo que corre en este equipo (`calibrar`), dice cómo está (`estado`),
//! toma los archivos de variables que no tienen la marca del traje (`adoptar`) y vigila los
//! motores (`vigilar`).

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::thread;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use daimon_traje::equipo;
use daimon_traje::medidor::{MedidorReal, PUERTO_MEDICION};
use daimon_traje::orquesta::{self, Equipo, Estado, Opciones, nombre};
use daimon_traje::senales::{Puertos, parse_puerto};
use daimon_traje::vigia::{self, Accion};
use daimon_traje::vigia_ejecuta::{self, Operaciones, OperacionesReal, nuevas_propuestas};
use daimon_traje::{Papel, PapelPerfil, Perfil, senales};
use serde_json::json;

const USO: &str = "uso: daimon-traje calibrar|estado|adoptar|vigilar|actuar --config <dir> [--repo <dir>] \
[--run <dir>] [--puerto-llm N] [--puerto-nucleo N] [--papel P]... [--accion reiniciar|recalibrar] \
[--puede-bajar] [--json]";

#[derive(Default)]
struct Cli {
    orden: String,
    config: Option<PathBuf>,
    repo: Option<PathBuf>,
    run: Option<PathBuf>,
    puertos: Puertos,
    papeles: Vec<Papel>,
    puede_bajar: bool,
    json: bool,
    accion: Option<String>,
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version") {
        println!("daimon-traje {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    match ejecutar(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(mensaje) => {
            eprintln!("daimon-traje: {mensaje}");
            ExitCode::FAILURE
        }
    }
}

fn leer_cli(args: &[String]) -> Result<Cli, String> {
    let mut it = args.iter();
    let orden = it.next().cloned().ok_or_else(|| USO.to_string())?;
    let mut cli = Cli {
        orden,
        ..Cli::default()
    };
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--config" => cli.config = Some(valor(&mut it, arg)?.into()),
            "--repo" => cli.repo = Some(valor(&mut it, arg)?.into()),
            "--run" => cli.run = Some(valor(&mut it, arg)?.into()),
            "--puerto-llm" => cli.puertos.llm = parse_puerto(&valor(&mut it, arg)?)?,
            "--puerto-nucleo" => cli.puertos.nucleo = parse_puerto(&valor(&mut it, arg)?)?,
            "--papel" => {
                let texto = valor(&mut it, arg)?;
                let papel = Papel::PRIORIDAD
                    .into_iter()
                    .find(|p| nombre(*p) == texto)
                    .ok_or_else(|| format!("no conozco el papel «{texto}»"))?;
                cli.papeles.push(papel);
            }
            "--puede-bajar" => cli.puede_bajar = true,
            "--accion" => cli.accion = Some(valor(&mut it, arg)?),
            "--json" => cli.json = true,
            otro => return Err(format!("opción desconocida «{otro}». {USO}")),
        }
    }
    Ok(cli)
}

fn valor<'a>(it: &mut impl Iterator<Item = &'a String>, flag: &str) -> Result<String, String> {
    it.next()
        .cloned()
        .ok_or_else(|| format!("{flag} necesita un valor"))
}

fn ejecutar(args: &[String]) -> Result<(), String> {
    let cli = leer_cli(args)?;
    let config = cli
        .config
        .clone()
        .ok_or_else(|| "falta --config <dir>".to_string())?;
    let repo = match cli.repo.clone() {
        Some(repo) => repo,
        None => buscar_repo()
            .ok_or_else(|| "no encuentro services/host: pasá --repo <dir>".to_string())?,
    };
    let mut opts = Opciones::desde_entorno(config, repo);
    match cli.orden.as_str() {
        "calibrar" => {
            opts.papeles = cli.papeles;
            opts.puede_bajar = cli.puede_bajar;
            calibrar(&opts)
        }
        "estado" => estado(&opts, cli.json),
        "adoptar" => {
            orquesta::adoptar(&opts).map_err(|e| e.to_string())?;
            println!(
                "Listo: los archivos sin marca quedaron con la del traje (la copia está al lado)."
            );
            Ok(())
        }
        "vigilar" => {
            let run = cli
                .run
                .clone()
                .ok_or_else(|| "falta --run <dir>".to_string())?;
            vigilar(&opts, &run, &cli.puertos)
        }
        "actuar" => actuar(opts, &cli),
        otro => Err(format!("no conozco «{otro}». {USO}")),
    }
}

/// Vigila los motores: cada vuelta lee las señales, decide con el vigía y ejecuta lo que toque.
/// Nunca baja modelos (`puede_bajar` queda en falso); las propuestas de bajar se anotan una vez por
/// arranque. Corre hasta que lo paren (Ctrl+C).
fn vigilar(opts: &Opciones, run: &Path, puertos: &Puertos) -> Result<(), String> {
    // Se sostiene mientras vigila: un segundo vigía en la misma carpeta se va sin hacer nada.
    let _candado = orquesta::tomar_candado_vigia(&opts.config).map_err(|e| e.to_string())?;
    let mut opts = opts.clone();
    opts.puede_bajar = false;
    let memoria = opts.config.join(vigia::NOMBRE_MEMORIA);
    // Quien usa sólo la nube no recibe propuestas de modelos locales; el vigía igual cuida los
    // motores que estén levantados.
    if !orquesta::solo_nube(&opts.config)
        && let (Ok(escalera), Ok(Some(perfil))) = (
            orquesta::leer_escalera(&opts),
            Perfil::cargar(&opts.ruta_perfil()),
        )
    {
        let mut ya = BTreeSet::new();
        for propuesta in nuevas_propuestas(&escalera, &perfil, &mut ya) {
            let _ = vigia_ejecuta::anotar_propuesta(&opts.config, epoch_ahora(), &propuesta);
        }
    }
    let mut ops = OperacionesReal::nuevo(opts.clone());
    println!("Vigilando los motores (una vuelta cada 10 s; Ctrl+C para parar).");
    loop {
        vuelta(&opts, run, puertos, &memoria, &mut ops);
        thread::sleep(vigia::PAUSA);
    }
}

/// Lo que pide el agente de Daimon por `/v1/traje/actuar`: reiniciar o recalibrar un papel, por
/// el mismo camino que el vigía (candado, parar, medir, guardar, levantar) y anotado en `traje.log`.
fn actuar(opts: Opciones, cli: &Cli) -> Result<(), String> {
    let [papel] = cli.papeles[..] else {
        return Err("actuar necesita un --papel".into());
    };
    let accion = match cli.accion.as_deref() {
        Some("reiniciar") => Accion::Reiniciar(papel),
        Some("recalibrar") => Accion::Recalibrar(papel),
        Some(otra) => {
            return Err(format!(
                "no conozco la acción «{otra}»: reiniciar o recalibrar"
            ));
        }
        None => return Err("actuar necesita --accion reiniciar|recalibrar".into()),
    };
    let perfil = Perfil::cargar(&opts.ruta_perfil())
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no hay perfil: primero hay que calibrar".to_string())?;
    let config = opts.config.clone();
    let mut ops = OperacionesReal::nuevo(opts);
    vigia_ejecuta::a_pedido(&config, epoch_ahora(), &accion, &perfil, &mut ops)?;
    println!(
        "Listo: {} {}.",
        vigia::nombre_accion(&accion),
        nombre(papel)
    );
    Ok(())
}

fn epoch_ahora() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Una vuelta del vigía. Lo que no se puede leer no actúa: se informa y se sigue.
fn vuelta(
    opts: &Opciones,
    run: &Path,
    puertos: &Puertos,
    memoria: &Path,
    ops: &mut dyn Operaciones,
) {
    // «Mecánico: Nadie»: no se repara nada solo. Lo pedido a mano (`actuar`) sigue andando.
    if orquesta::mecanico_apagado(&opts.config) {
        return;
    }
    let perfil = match Perfil::cargar(&opts.ruta_perfil()) {
        Ok(Some(perfil)) => perfil,
        Ok(None) => return,
        Err(e) => return eprintln!("vigía: {e}"),
    };
    let ahora = epoch_ahora();
    let mut mem = vigia::cargar_memoria(memoria);
    let antes_mem = mem.clone();
    let senales = match senales::leer(run, &perfil, &mem, ahora, puertos) {
        Ok(senales) => senales,
        Err(e) => return eprintln!("vigía: {e}"),
    };
    if let Err(e) = vigia_ejecuta::paso(&opts.config, ahora, &senales, &perfil, &mut mem, ops) {
        eprintln!("vigía: {e}");
    }
    if mem != antes_mem
        && let Err(e) = vigia::guardar_memoria(memoria, &mem)
    {
        eprintln!("vigía: {e}");
    }
}

/// Mide el equipo una vez y calibra. El tope de 15 min corre desde acá.
fn calibrar(opts: &Opciones) -> Result<(), String> {
    let equipo = Equipo {
        huella: equipo::huella(&opts.motor),
        libre: equipo::libre(),
    };
    let mut medidor = MedidorReal {
        motor: opts.motor.clone(),
        carpeta_modelos: opts.carpeta_modelos.clone(),
        puerto: PUERTO_MEDICION,
    };
    let inicio = Instant::now();
    let reloj = move || inicio.elapsed();
    let bajar = |modelo: &str| orquesta::bajar_modelo(opts, modelo);
    println!("Calibrando (tope de {} min)...", opts.tope.as_secs() / 60);
    let perfil = orquesta::calibrar(opts, &equipo, &mut medidor, &reloj, &bajar)
        .map_err(|e| e.to_string())?;
    for papel in Papel::PRIORIDAD {
        if let Some(entrada) = perfil.papeles.get(&papel) {
            println!("  {:<9} {}", nombre(papel), resumen(entrada));
        }
    }
    println!("Perfil guardado en {}", opts.ruta_perfil().display());
    Ok(())
}

fn resumen(entrada: &PapelPerfil) -> String {
    let que = match (&entrada.medicion, entrada.apagado) {
        (_, true) => "apagado".to_string(),
        (None, false) => "sin medir (prudente, en el procesador)".to_string(),
        (Some(m), false) => format!(
            "{:.1} tok/s escribiendo{}",
            m.escribe_tps,
            if entrada.lento {
                ", lento: no llegó al piso"
            } else {
                ""
            }
        ),
    };
    let fijo = if entrada.fijo { " [fijo a mano]" } else { "" };
    format!("{} rank {}: {que}{fijo}", entrada.model_id, entrada.rank)
}

fn estado(opts: &Opciones, json_salida: bool) -> Result<(), String> {
    let huella = equipo::huella(&opts.motor);
    let e: Estado = orquesta::estado(opts, &huella).map_err(|e| e.to_string())?;
    let motivo_nube = e
        .perfil
        .as_ref()
        .and_then(daimon_traje::nube::recomendacion);
    if json_salida {
        let salida = json!({
            "calibrado": e.calibrado,
            "huella_cambio": e.huella_cambio,
            "puede_subir": e.puede_subir,
            "sin_marca": e.sin_marca,
            "perfil": e.perfil,
            "cambiaria": e.cambiaria,
            "aviso": e.aviso,
            "solo_nube": e.solo_nube,
            "nube": {
                "recomienda": motivo_nube.is_some(),
                "motivo": motivo_nube,
            },
        });
        println!("{salida}");
        return Ok(());
    }
    match &e.perfil {
        Some(p) => println!("Calibrado: {} papeles en el perfil.", p.papeles.len()),
        None => println!("Sin calibrar: corré «daimon-traje calibrar»."),
    }
    if let Some(aviso) = &e.aviso {
        println!("Aviso: no pude simular las variables: {aviso}");
    }
    if let Some(motivo) = &motivo_nube {
        println!("{motivo}");
    }
    if e.huella_cambio {
        println!("El equipo cambió desde la calibración: conviene recalibrar.");
    }
    if !e.puede_subir.is_empty() {
        let nombres: Vec<&str> = e.puede_subir.iter().map(|p| nombre(*p)).collect();
        println!("Puede subir: {}.", nombres.join(", "));
    }
    for archivo in &e.sin_marca {
        let cuantas = e
            .cambiaria
            .as_ref()
            .and_then(|c| c.get(archivo))
            .and_then(|v| v.as_object())
            .map_or(0, |o| o.len());
        println!(
            "Sin la marca del traje (no se tocan; «adoptar» toma la copia): {archivo} ({cuantas} variables)."
        );
    }
    Ok(())
}

/// La raíz del repo: la primera carpeta hacia arriba (desde el directorio actual o el binario) que
/// tenga `services/host`.
fn buscar_repo() -> Option<PathBuf> {
    let inicios = [
        std::env::current_dir().ok(),
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf)),
    ];
    inicios.into_iter().flatten().find_map(|inicio| {
        inicio
            .ancestors()
            .find(|d| d.join("services/host").is_dir())
            .map(Path::to_path_buf)
    })
}
