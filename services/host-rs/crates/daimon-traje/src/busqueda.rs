//! Búsqueda por papel: el modelo más grande de la escalera que cumple el piso, con las perillas
//! más rápidas que entran en el presupuesto. Es pura: la medición la hace un `Medidor`.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde_json::Value;

use crate::equipo::Libre;
use crate::perfil::{Medicion, Papel, PapelPerfil, Perillas};

pub const MARGEN_VRAM_MB: u64 = 600;
pub const MARGEN_RAM_MB: u64 = 6144;
pub const CTX_MAX: u32 = 32768;
/// Techo de contexto de la charla: `CHARLA_CTX` de `scripts/start-nucleo.sh` (8192).
pub const CTX_CHARLA: u32 = 8192;
/// Techo de contexto de la visión: `c = 4096` de OCR y vista en `scripts/start-nucleo.sh`.
pub const CTX_VISION: u32 = 4096;
pub const CTX_MIN_CODIGO: u32 = 16384;
/// Piso de contexto para charla y papeles de imagen (no viene de las restricciones: es el mínimo
/// que se acepta al bajar el contexto por falta de memoria).
pub const CTX_MIN_OTROS: u32 = 2048;
/// Capas de expertos de Mellum, la referencia de la búsqueda MoE.
pub const CAPAS_MOE: u32 = 48;
/// «Todas las capas en placa».
pub const CAPAS_TODAS: u32 = 99;
pub const PISO_CHARLA_TPS: f64 = 20.0;
pub const PISO_CODIGO_TPS: f64 = 10.0;
pub const PISO_IMAGEN_S: f64 = 15.0;
const UBATCH_BASE: u32 = 512;
const UBATCH_GRILLA: [u32; 2] = [256, 512];
/// Fracción densa que se supone para estimar el arranque de un MoE. Sólo ubica la primera
/// medición: la búsqueda igual corre sobre todo el rango.
const FRACCION_DENSA_ESTIMADA: f64 = 0.25;

/// Un escalón de la escalera (Tarea 1), ya en MB y con el nombre que usa el traje.
#[derive(Debug, Clone, PartialEq)]
pub struct Escalon {
    pub model_id: String,
    pub rank: u32,
    pub archivos: BTreeMap<String, String>,
    pub vram_mb: u64,
    pub ram_mb: u64,
    pub moe: bool,
    pub estimado: bool,
    pub instalado: bool,
}

impl Escalon {
    /// Lee un escalón del JSON de `daimon_o escalera`. `None` si le falta un campo obligatorio.
    pub fn desde_json(valor: &Value) -> Option<Escalon> {
        let mut archivos = BTreeMap::new();
        for (clave, archivo) in valor.get("files")?.as_object()? {
            archivos.insert(clave.clone(), archivo.as_str()?.to_string());
        }
        Some(Escalon {
            model_id: valor.get("model_id")?.as_str()?.to_string(),
            rank: valor.get("rank")?.as_u64()? as u32,
            archivos,
            vram_mb: gb_a_mb(valor.get("vram_gb")?.as_f64()?),
            ram_mb: gb_a_mb(valor.get("ram_gb")?.as_f64()?),
            moe: valor.get("moe").and_then(Value::as_bool).unwrap_or(false),
            estimado: valor.get("basis").and_then(Value::as_str) == Some("estimado"),
            instalado: valor
                .get("installed")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        })
    }
}

fn gb_a_mb(gb: f64) -> u64 {
    (gb * 1024.0).round() as u64
}

/// Lo que se puede gastar: lo libre menos los márgenes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Presupuesto {
    pub vram_mb: u64,
    pub ram_mb: u64,
    pub nucleos: u32,
}

impl Presupuesto {
    /// Lo libre menos los márgenes (600 MB de VRAM y 6144 MB de RAM), sin bajar de cero.
    pub fn desde_libre(libre: Libre, nucleos: u32) -> Presupuesto {
        Presupuesto {
            vram_mb: libre.vram_mb.saturating_sub(MARGEN_VRAM_MB),
            ram_mb: libre.ram_mb.saturating_sub(MARGEN_RAM_MB),
            nucleos,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FallaCarga {
    SinMemoria,
    NoArranca(String),
    Tiempo,
}

/// Mide un escalón con unas perillas. El medidor real corre el motor; el de los tests es falso.
pub trait Medidor {
    fn medir(
        &mut self,
        papel: Papel,
        escalon: &Escalon,
        perillas: &Perillas,
    ) -> Result<Medicion, FallaCarga>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct Resultado {
    /// `None` significa apagado.
    pub perfil: Option<PapelPerfil>,
    /// Lo que consumió el papel elegido (VRAM y RAM medidas; núcleos no se reparten: 0).
    pub gasto: Presupuesto,
}

/// Elige el escalón y las perillas de un papel. Recorre la escalera por rank: el primero que
/// cumple el piso gana. Si ninguno lo cumple, queda el más rápido que entró, marcado `lento`.
pub fn calibrar_papel(
    papel: Papel,
    escalera: &[Escalon],
    presupuesto: &Presupuesto,
    med: &mut dyn Medidor,
) -> Resultado {
    let mut instalados: Vec<&Escalon> = escalera.iter().filter(|e| e.instalado).collect();
    instalados.sort_by_key(|e| e.rank);

    let mut ultimo_recurso: Option<(f64, Resultado)> = None;
    for escalon in instalados {
        // La RAM es restricción dura: un escalón que no cabe en RAM no se carga para medirlo. La
        // VRAM no descarta: lo que no entra en placa va al procesador.
        if escalon.ram_mb > presupuesto.ram_mb {
            continue;
        }
        let Some((perillas, medicion)) = calibrar_escalon(papel, escalon, presupuesto, med) else {
            continue;
        };
        let gasto = gasto_de(&medicion);
        if piso(papel, &medicion, perillas.ctx) {
            return Resultado {
                perfil: Some(perfil_de(escalon, perillas, medicion, false)),
                gasto,
            };
        }
        let velocidad = velocidad(papel, &medicion);
        if ultimo_recurso
            .as_ref()
            .is_none_or(|(mejor, _)| velocidad > *mejor)
        {
            let perfil = perfil_de(escalon, perillas, medicion, true);
            ultimo_recurso = Some((
                velocidad,
                Resultado {
                    perfil: Some(perfil),
                    gasto,
                },
            ));
        }
    }
    match ultimo_recurso {
        Some((_, resultado)) => resultado,
        None => Resultado {
            perfil: None,
            gasto: Presupuesto {
                vram_mb: 0,
                ram_mb: 0,
                nucleos: 0,
            },
        },
    }
}

/// ¿La medición cumple el piso de su papel? Código exige además `ctx >= 16384`.
pub fn piso(papel: Papel, m: &Medicion, ctx: u32) -> bool {
    match papel {
        Papel::Charla => m.escribe_tps >= PISO_CHARLA_TPS,
        Papel::Codigo => ctx >= CTX_MIN_CODIGO && m.escribe_tps >= PISO_CODIGO_TPS,
        Papel::Capturas | Papel::Imagenes => m.segundos_imagen.is_some_and(|s| s <= PISO_IMAGEN_S),
    }
}

/// Velocidad para ordenar los últimos recursos: tok/s, o segundos invertidos (negativos, así
/// que más alto es mejor) en los papeles de imagen.
fn velocidad(papel: Papel, m: &Medicion) -> f64 {
    match papel {
        Papel::Capturas | Papel::Imagenes => {
            m.segundos_imagen.map(|s| -s).unwrap_or(f64::NEG_INFINITY)
        }
        Papel::Charla | Papel::Codigo => m.escribe_tps,
    }
}

fn gasto_de(m: &Medicion) -> Presupuesto {
    Presupuesto {
        vram_mb: m.vram_mb,
        ram_mb: m.ram_mb,
        nucleos: 0,
    }
}

fn perfil_de(
    escalon: &Escalon,
    perillas: Perillas,
    medicion: Medicion,
    lento: bool,
) -> PapelPerfil {
    PapelPerfil {
        model_id: escalon.model_id.clone(),
        rank: escalon.rank,
        perillas,
        medicion: Some(medicion),
        lento,
        apagado: false,
        fijo: false,
        // Lo llena quien guarda el perfil: la búsqueda no conoce el reloj.
        fecha: String::new(),
    }
}

/// Clave de caché: las cinco perillas que cambian la medición.
type Clave = (u32, Option<u32>, u32, u32, u32);

/// Mide con caché (cada carga cuesta hasta 90 s) y lleva las banderas de la búsqueda.
struct Sonda<'a> {
    papel: Papel,
    escalon: &'a Escalon,
    presupuesto: &'a Presupuesto,
    med: &'a mut dyn Medidor,
    cache: HashMap<Clave, Result<Medicion, FallaCarga>>,
    sin_memoria: bool,
    fatal: bool,
}

impl Sonda<'_> {
    fn medir(&mut self, p: &Perillas) -> Result<Medicion, FallaCarga> {
        let clave = (p.capas_placa, p.n_cpu_moe, p.ctx, p.ubatch, p.hilos);
        if let Some(previa) = self.cache.get(&clave) {
            return previa.clone();
        }
        let medida = self.med.medir(self.papel, self.escalon, p);
        // Una línea por carga real: sin esto, un papel apagado no decía por qué (Tarea 10).
        eprintln!(
            "  midiendo {} {} rank {}: capas {} expertos afuera {:?} ctx {} ub {} hilos {} → {}",
            format!("{:?}", self.papel).to_lowercase(),
            self.escalon.model_id,
            self.escalon.rank,
            p.capas_placa,
            p.n_cpu_moe,
            p.ctx,
            p.ubatch,
            p.hilos,
            match &medida {
                Ok(m) => format!(
                    "{:.1} tok/s, {} MB placa, {} MB RAM",
                    m.escribe_tps, m.vram_mb, m.ram_mb
                ),
                Err(FallaCarga::SinMemoria) => "sin memoria".to_string(),
                Err(FallaCarga::Tiempo) => "se pasó del plazo".to_string(),
                Err(FallaCarga::NoArranca(motivo)) => format!("no arranca: {motivo}"),
            }
        );
        self.cache.insert(clave, medida.clone());
        medida
    }

    /// La medición si entra en VRAM y RAM del presupuesto; si no, `None`. Un arranque fallado
    /// marca el escalón entero como caído.
    fn entra(&mut self, p: &Perillas) -> Option<Medicion> {
        if self.fatal {
            return None;
        }
        match self.medir(p) {
            Ok(m)
                if m.vram_mb <= self.presupuesto.vram_mb && m.ram_mb <= self.presupuesto.ram_mb =>
            {
                Some(m)
            }
            // Cargó pero se pasa de lo que queda: es falta de memoria igual que un OOM, y también
            // tiene que hacer bajar el contexto (1650 real, 15/12: el código quedaba apagado).
            Ok(_) | Err(FallaCarga::SinMemoria) => {
                self.sin_memoria = true;
                None
            }
            Err(FallaCarga::Tiempo) => None,
            Err(FallaCarga::NoArranca(_)) => {
                self.fatal = true;
                None
            }
        }
    }
}

fn perillas(capas: u32, n_cpu_moe: Option<u32>, ctx: u32, ubatch: u32, hilos: u32) -> Perillas {
    Perillas {
        capas_placa: capas,
        n_cpu_moe,
        ctx,
        ubatch,
        hilos,
    }
}

/// Hilos base de charla y de búsqueda: núcleos menos 2, con piso de 2.
fn hilos_base(nucleos: u32) -> u32 {
    nucleos.saturating_sub(2).max(2)
}

/// Grilla de hilos: núcleos menos 4 y menos 2, con piso de 2 (sin repetidos).
fn hilos_grilla(nucleos: u32) -> Vec<u32> {
    let set: BTreeSet<u32> = [nucleos.saturating_sub(4).max(2), hilos_base(nucleos)]
        .into_iter()
        .collect();
    set.into_iter().collect()
}

/// Contexto con el que se empieza a medir cada papel: su techo de producción.
pub fn ctx_inicial(papel: Papel) -> u32 {
    match papel {
        Papel::Charla => CTX_CHARLA,
        Papel::Codigo => CTX_MAX,
        Papel::Capturas | Papel::Imagenes => CTX_VISION,
    }
}

/// Un escalón: baja el contexto por la mitad mientras haya `SinMemoria`, hasta su piso.
fn calibrar_escalon(
    papel: Papel,
    escalon: &Escalon,
    presupuesto: &Presupuesto,
    med: &mut dyn Medidor,
) -> Option<(Perillas, Medicion)> {
    let minimo_ctx = if papel == Papel::Codigo {
        CTX_MIN_CODIGO
    } else {
        CTX_MIN_OTROS
    };
    let mut sonda = Sonda {
        papel,
        escalon,
        presupuesto,
        med,
        cache: HashMap::new(),
        sin_memoria: false,
        fatal: false,
    };
    if let Some(hallado) = recorrer_contextos(&mut sonda, minimo_ctx, false) {
        return Some(hallado);
    }
    // Un MoE que no entra en placa ni con todos los expertos afuera ni con menos contexto corre
    // entero en el procesador, como un denso con cero capas: más lento, pero no apagado.
    if sonda.fatal || !escalon.moe || matches!(papel, Papel::Capturas | Papel::Imagenes) {
        return None;
    }
    recorrer_contextos(&mut sonda, minimo_ctx, true)
}

/// Desde el techo del papel, baja el contexto por la mitad mientras falte memoria.
fn recorrer_contextos(
    sonda: &mut Sonda,
    minimo_ctx: u32,
    al_procesador: bool,
) -> Option<(Perillas, Medicion)> {
    let mut ctx = ctx_inicial(sonda.papel);
    loop {
        sonda.sin_memoria = false;
        if let Some(hallado) = buscar_en_contexto(sonda, ctx, al_procesador) {
            return Some(hallado);
        }
        if sonda.fatal || !sonda.sin_memoria || ctx / 2 < minimo_ctx {
            return None;
        }
        ctx /= 2;
    }
}

/// Con un contexto fijo: busca la carga en placa y después la grilla de perillas.
fn buscar_en_contexto(
    s: &mut Sonda,
    ctx: u32,
    al_procesador: bool,
) -> Option<(Perillas, Medicion)> {
    let papel = s.papel;
    let nucleos = s.presupuesto.nucleos;
    let es_imagen = matches!(papel, Papel::Capturas | Papel::Imagenes);
    let base_hilos = hilos_base(nucleos);
    let vram_presupuesto = s.presupuesto.vram_mb;

    // 1) Cuánto va a la placa. Imagen: todo al procesador. MoE: todas las capas en placa y se
    //    busca cuántos expertos van al procesador. Denso: se busca cuántas capas van a placa.
    let (capas, n_moe) = if es_imagen {
        (0, None)
    } else if s.escalon.moe {
        if vram_presupuesto == 0 || al_procesador {
            (0, Some(CAPAS_MOE))
        } else {
            let arranque = pivote_moe(s.escalon.vram_mb, vram_presupuesto);
            let hallado = minimo_que_entra(0, CAPAS_MOE, arranque, &mut |n| {
                s.entra(&perillas(
                    CAPAS_TODAS,
                    Some(n),
                    ctx,
                    UBATCH_BASE,
                    base_hilos,
                ))
                .is_some()
            })?;
            (CAPAS_TODAS, Some(hallado))
        }
    } else if vram_presupuesto == 0 {
        // Sin placa no hay capas que repartir: el motor iría al procesador igual.
        (0, None)
    } else {
        denso_en_placa(s, ctx, base_hilos, vram_presupuesto)?
    };
    // 2) Grilla: código prueba ubatch y hilos; imagen sólo hilos; charla, la base.
    let ubatches: Vec<u32> = if papel == Papel::Codigo {
        UBATCH_GRILLA.to_vec()
    } else {
        vec![UBATCH_BASE]
    };
    let hilos: Vec<u32> = if papel == Papel::Charla {
        vec![base_hilos]
    } else {
        hilos_grilla(nucleos)
    };

    let mut mejor: Option<(f64, Perillas, Medicion)> = None;
    for &ubatch in &ubatches {
        for &h in &hilos {
            let p = perillas(capas, n_moe, ctx, ubatch, h);
            let Some(m) = s.entra(&p) else { continue };
            let v = velocidad(papel, &m);
            if mejor.as_ref().is_none_or(|(previa, _, _)| v > *previa) {
                mejor = Some((v, p, m));
            }
        }
    }
    mejor.map(|(_, p, m)| (p, m))
}

/// Denso con placa: cuántas capas van a la placa. `None` si ni con cero capas entra.
fn denso_en_placa(
    s: &mut Sonda,
    ctx: u32,
    base_hilos: u32,
    vram_presupuesto: u64,
) -> Option<(u32, Option<u32>)> {
    let arranque = if s.escalon.vram_mb <= vram_presupuesto {
        CAPAS_TODAS
    } else {
        0
    };
    // Se busca el mínimo de `CAPAS_TODAS - c`: así "más capas en placa" es lo que falla.
    let x = minimo_que_entra(0, CAPAS_TODAS, CAPAS_TODAS - arranque, &mut |x| {
        s.entra(&perillas(
            CAPAS_TODAS - x,
            None,
            ctx,
            UBATCH_BASE,
            base_hilos,
        ))
        .is_some()
    })?;
    Some((CAPAS_TODAS - x, None))
}

/// Arranque de un MoE: los expertos que hacen falta para que la carga estimada entre. Sólo
/// ubica la primera medición; la búsqueda igual cubre todo el rango.
fn pivote_moe(vram_mb: u64, vram_presupuesto: u64) -> u32 {
    if vram_mb == 0 {
        return 0;
    }
    let fraccion = vram_presupuesto as f64 / vram_mb as f64;
    let parte_expertos = (fraccion - FRACCION_DENSA_ESTIMADA) / (1.0 - FRACCION_DENSA_ESTIMADA);
    let n = (CAPAS_MOE as f64 * (1.0 - parte_expertos)).ceil();
    n.clamp(0.0, CAPAS_MOE as f64) as u32
}

/// Mínimo `x` en `[lo, hi]` con `entra(x)`, si `entra` es falso y después verdadero. `arranque`
/// se prueba primero y decide de qué lado sigue la búsqueda. `None` si ni `hi` entra.
fn minimo_que_entra(
    lo: u32,
    hi: u32,
    arranque: u32,
    entra: &mut dyn FnMut(u32) -> bool,
) -> Option<u32> {
    let a = arranque.clamp(lo, hi);
    if entra(a) {
        binaria(lo, a, entra)
    } else {
        binaria(a + 1, hi, entra)
    }
}

fn binaria(lo: u32, hi: u32, entra: &mut dyn FnMut(u32) -> bool) -> Option<u32> {
    if lo > hi || !entra(hi) {
        return None;
    }
    let (mut a, mut b) = (lo, hi);
    while a < b {
        let medio = a + (b - a) / 2;
        if entra(medio) {
            b = medio;
        } else {
            a = medio + 1;
        }
    }
    Some(a)
}
