//! Cuándo conviene la nube: si la charla o el código no andan bien en esta máquina, lo local no
//! sirve para trabajar y el traje lo dice en vez de proponer modelos locales (15/12).

use crate::{Papel, Perfil};

/// Los papeles que deciden: sin charla o sin código que anden, lo local no alcanza para trabajar.
/// La visión apagada sola no manda a la nube (las capturas también las puede ver la nube aparte).
const PAPELES_QUE_DECIDEN: [(Papel, &str); 2] =
    [(Papel::Charla, "la charla"), (Papel::Codigo, "el código")];

/// La recomendación: `Some(motivo)` si conviene la nube, `None` si lo local alcanza.
pub fn recomendacion(perfil: &Perfil) -> Option<String> {
    let mut faltan = Vec::new();
    for (papel, texto) in PAPELES_QUE_DECIDEN {
        match perfil.papeles.get(&papel) {
            None => faltan.push(format!("{texto} no tiene modelo local que entre")),
            Some(pp) if pp.apagado => faltan.push(format!("{texto} no entra en esta máquina")),
            Some(pp) if pp.lento => faltan.push(format!("{texto} va más lento que el piso")),
            Some(_) => {}
        }
    }
    if faltan.is_empty() {
        return None;
    }
    Some(format!(
        "En esta máquina conviene la nube: {}.",
        faltan.join(" y ")
    ))
}
