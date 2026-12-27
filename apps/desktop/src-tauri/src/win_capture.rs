//! Captura de pantalla nativa de Windows con GDI.
//!
//! Windows no pide permiso para leer la pantalla, así que no hace falta el portal ni el
//! `getDisplayMedia` del webview (que pregunta una pantalla por vez). Acá se copia cada
//! monitor tal cual está en el escritorio virtual y se entrega la misma forma que el
//! ayudante de Linux: su lugar y un JPEG en base64.

use base64::Engine as _;

#[cfg(windows)]
use windows::core::BOOL;
#[cfg(windows)]
use windows::Win32::Foundation::{LPARAM, RECT};
#[cfg(windows)]
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC,
    GetMonitorInfoW, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT,
    DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, HMONITOR, MONITORINFO, SRCCOPY,
};

#[cfg(windows)]
use crate::capture::{CapturedScreen, NO_IMAGES};

/// Pasa los píxeles BGRA de un DIB a un JPEG en base64, escalado a `max_width` sin deformar.
///
/// `stride` es el ancho en bytes de cada fila del DIB (puede traer relleno) y `bottom_up`
/// dice si la primera fila del buffer es la de abajo, como en un DIB normal de Windows.
pub fn bgra_to_jpeg(
    bgra: &[u8],
    stride: usize,
    width: u32,
    height: u32,
    bottom_up: bool,
    max_width: u32,
) -> Result<String, String> {
    if width == 0 || height == 0 {
        return Err("La pantalla no tiene tamaño.".into());
    }
    let row_bytes = width as usize * 4;
    // El DIB puede traer relleno al final de cada fila además de las filas invertidas.
    if stride < row_bytes || bgra.len() < stride * height as usize {
        return Err("La captura de la pantalla llegó incompleta.".into());
    }

    // GDI entrega BGRA y el JPEG quiere RGB: se reordenan los canales al deshacer el stride.
    let mut rgb = Vec::with_capacity(row_bytes / 4 * height as usize * 3);
    for y in 0..height as usize {
        let row = if bottom_up { height as usize - 1 - y } else { y };
        let start = row * stride;
        for pixel in bgra[start..start + row_bytes].as_chunks::<4>().0 {
            rgb.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
        }
    }
    let image = image::RgbImage::from_raw(width, height, rgb)
        .ok_or("La captura de la pantalla llegó incompleta.")?;

    // Se achica sólo si hace falta; una pantalla más chica que el máximo viaja tal cual.
    let target_width = width.min(max_width.max(1));
    let target_height = if target_width == width {
        height
    } else {
        ((u64::from(height) * u64::from(target_width) + u64::from(width) / 2) / u64::from(width)).max(1) as u32
    };
    let scaled = if target_width == width {
        image
    } else {
        image::imageops::resize(&image, target_width, target_height, image::imageops::FilterType::Triangle)
    };

    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 92)
        .encode(&scaled, target_width, target_height, image::ExtendedColorType::Rgb8)
        .map_err(|error| format!("No se pudo comprimir la captura de pantalla ({error})."))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(jpeg))
}

/// Captura todos los monitores, cada uno con su rectángulo en el escritorio virtual.
///
/// La app es per-monitor DPI aware, así que el rectángulo de `GetMonitorInfoW` y los píxeles
/// de `BitBlt` están en la misma escala: no hay que convertir nada.
#[cfg(windows)]
pub fn capture_all(max_width: u32) -> Result<Vec<CapturedScreen>, String> {
    let mut screens = Vec::new();
    for rect in monitor_rects()? {
        let width = (rect.right - rect.left).max(0) as u32;
        let height = (rect.bottom - rect.top).max(0) as u32;
        if width == 0 || height == 0 {
            continue;
        }
        let image = capture_rect(&rect, width, height, max_width)?;
        screens.push(CapturedScreen { x: rect.left, y: rect.top, width, height, image });
    }
    if screens.is_empty() {
        return Err(NO_IMAGES.into());
    }
    Ok(screens)
}

/// Los rectángulos de todos los monitores, en coordenadas del escritorio virtual.
#[cfg(windows)]
fn monitor_rects() -> Result<Vec<RECT>, String> {
    unsafe extern "system" fn collect(monitor: HMONITOR, _dc: HDC, _rect: *mut RECT, data: LPARAM) -> BOOL {
        // SAFETY: `data` es el `Vec` que vive en `monitor_rects` durante toda la enumeración.
        let rects = unsafe { &mut *(data.0 as *mut Vec<RECT>) };
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
            rects.push(info.rcMonitor);
        }
        // Un monitor que no contesta no cancela la captura de los demás.
        BOOL(1)
    }

    let mut rects = Vec::new();
    let found = unsafe { EnumDisplayMonitors(None, None, Some(collect), LPARAM(&mut rects as *mut _ as isize)) };
    if !found.as_bool() {
        return Err(format!("No se pudieron listar las pantallas ({}).", std::io::Error::last_os_error()));
    }
    Ok(rects)
}

/// Los recursos de GDI de una captura, para soltarlos también cuando algo falla a mitad.
#[cfg(windows)]
#[derive(Default)]
struct Gdi {
    screen: HDC,
    memory: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
}

#[cfg(windows)]
impl Drop for Gdi {
    fn drop(&mut self) {
        unsafe {
            if !self.memory.is_invalid() {
                // El bitmap no se puede borrar mientras siga elegido en el DC.
                if !self.previous.is_invalid() {
                    SelectObject(self.memory, self.previous);
                }
                if !self.bitmap.is_invalid() {
                    let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
                }
                let _ = DeleteDC(self.memory);
            }
            if !self.screen.is_invalid() {
                ReleaseDC(None, self.screen);
            }
        }
    }
}

/// Copia un monitor a un DIB de 32 bits y lo pasa a JPEG.
#[cfg(windows)]
fn capture_rect(rect: &RECT, width: u32, height: u32, max_width: u32) -> Result<String, String> {
    let mut gdi = Gdi::default();
    unsafe {
        gdi.screen = GetDC(None);
        if gdi.screen.is_invalid() {
            return Err("No se pudo acceder a la pantalla.".into());
        }
        gdi.memory = CreateCompatibleDC(Some(gdi.screen));
        if gdi.memory.is_invalid() {
            return Err("No se pudo preparar la copia de la pantalla.".into());
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                // Altura negativa: las filas del DIB vienen de arriba abajo.
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
        gdi.bitmap = CreateDIBSection(Some(gdi.screen), &info, DIB_RGB_COLORS, &mut bits, None, 0)
            .map_err(|error| format!("No se pudo reservar la imagen de la pantalla ({error})."))?;
        if bits.is_null() {
            return Err("No se pudo reservar la imagen de la pantalla.".into());
        }
        gdi.previous = SelectObject(gdi.memory, HGDIOBJ(gdi.bitmap.0));
        if gdi.previous.is_invalid() {
            return Err("No se pudo preparar la imagen de la pantalla.".into());
        }
        // SRCCOPY copia los píxeles y CAPTUREBLT incluye las ventanas por capas, que si no
        // salen negras. El DC de pantalla cubre el escritorio virtual entero.
        BitBlt(gdi.memory, 0, 0, width as i32, height as i32, Some(gdi.screen), rect.left, rect.top, SRCCOPY | CAPTUREBLT)
            .map_err(|error| format!("No se pudo copiar la pantalla ({error})."))?;
        // 32 bpp ya es múltiplo de 4: cada fila mide exactamente `width * 4`.
        let stride = width as usize * 4;
        let pixels = std::slice::from_raw_parts(bits as *const u8, stride * height as usize);
        bgra_to_jpeg(pixels, stride, width, height, false, max_width)
    }
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;

    use super::bgra_to_jpeg;

    fn decode(image: &str) -> image::RgbImage {
        let bytes = base64::engine::general_purpose::STANDARD.decode(image).unwrap();
        let decoder = image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(bytes)).unwrap();
        image::DynamicImage::from_decoder(decoder).unwrap().to_rgb8()
    }

    #[test]
    fn a_wide_screen_is_scaled_to_the_maximum_width() {
        let (width, height) = (3840u32, 2160u32);
        let pixels = vec![0u8; (width * height * 4) as usize];

        let jpeg = bgra_to_jpeg(&pixels, (width * 4) as usize, width, height, false, 1920).unwrap();

        assert_eq!(decode(&jpeg).dimensions(), (1920, 1080));
    }

    #[test]
    fn a_screen_narrower_than_the_maximum_is_not_enlarged() {
        let (width, height) = (800u32, 600u32);
        let pixels = vec![0u8; (width * height * 4) as usize];

        let jpeg = bgra_to_jpeg(&pixels, (width * 4) as usize, width, height, false, 1920).unwrap();

        assert_eq!(decode(&jpeg).dimensions(), (800, 600));
    }

    /// Un píxel BGRA azul puro ([255, 0, 0]) tiene que llegar azul al otro lado: si se
    /// confunden los canales, la captura sale con los colores cambiados.
    #[test]
    fn a_blue_pixel_stays_blue() {
        let pixels = [255u8, 0, 0, 255];

        let decoded = decode(&bgra_to_jpeg(&pixels, 4, 1, 1, false, 1920).unwrap());

        let pixel = decoded.get_pixel(0, 0);
        assert!(pixel[2] > 200 && pixel[0] < 60 && pixel[1] < 60, "llegó {pixel:?}");
    }

    /// Un DIB de Windows puede venir de abajo arriba: la primera fila del buffer es la de
    /// abajo. Si no se da vuelta, la captura sale invertida.
    #[test]
    fn a_bottom_up_buffer_keeps_its_rows_in_place() {
        // Arriba rojo, abajo azul; en el buffer de abajo arriba, primero va el azul.
        let red = [0u8, 0, 255, 255];
        let blue = [255u8, 0, 0, 255];
        let pixels = [blue, blue, red, red].concat();

        let decoded = decode(&bgra_to_jpeg(&pixels, 8, 2, 2, true, 1920).unwrap());

        let top = decoded.get_pixel(0, 0);
        let bottom = decoded.get_pixel(0, 1);
        assert!(top[0] > 200 && top[2] < 60, "la de arriba llegó {top:?}");
        assert!(bottom[2] > 200 && bottom[0] < 60, "la de abajo llegó {bottom:?}");
    }
}
