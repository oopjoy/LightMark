use crate::storage::{error, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs::File,
    io::{Cursor, Write},
    path::Path,
    sync::mpsc::{channel, Sender},
    time::Duration,
};
use tauri::{webview::PlatformWebview, WebviewWindow};
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment6, ICoreWebView2_7},
    PrintToPdfCompletedHandler,
};
use windows_core::{Interface, HSTRING};

// WebView2 COM objects and callbacks stay on the UI thread. Only the export
// worker waits for completion, and no native handle is sent between threads.
fn on_view<T: Send + 'static>(
    window: &WebviewWindow,
    f: impl FnOnce(PlatformWebview, Sender<Result<T>>) -> windows_core::Result<()> + Send + 'static,
) -> Result<T> {
    let (tx, rx) = channel();
    window
        .with_webview(move |view| {
            if let Err(e) = f(view, tx.clone()) {
                let _ = tx.send(Err(error(e)));
            }
        })
        .map_err(error)?;
    rx.recv_timeout(Duration::from_secs(100))
        .map_err(|_| "WebView2 导出未完成，请重试".to_owned())?
}

pub fn pdf(window: &WebviewWindow, path: &Path) -> Result<()> {
    let destination = HSTRING::from(path.as_os_str());
    on_view(window, move |view, tx| {
        let handler = PrintToPdfCompletedHandler::create(Box::new(move |status, ok| {
            let result = status.map_err(error).and_then(|_| {
                if ok {
                    Ok(())
                } else {
                    Err("PDF 生成失败".into())
                }
            });
            let _ = tx.send(result);
            Ok(())
        }));
        // SAFETY: the view and settings are used on the UI thread and WebView2
        // retains the completion handler until the asynchronous job finishes.
        unsafe {
            let browser: ICoreWebView2_7 = view.controller().CoreWebView2()?.cast()?;
            let environment: ICoreWebView2Environment6 = view.environment().cast()?;
            let print = environment.CreatePrintSettings()?;
            print.SetPageWidth(210.0 / 25.4)?;
            print.SetPageHeight(297.0 / 25.4)?;
            print.SetMarginTop(18.0 / 25.4)?;
            print.SetMarginBottom(18.0 / 25.4)?;
            print.SetMarginLeft(18.0 / 25.4)?;
            print.SetMarginRight(18.0 / 25.4)?;
            print.SetShouldPrintBackgrounds(true)?;
            print.SetShouldPrintHeaderAndFooter(false)?;
            browser.PrintToPdf(&destination, &print, &handler)
        }
    })
}

fn tile(window: &WebviewWindow, y: u32, height: u32, scale: f64) -> Result<Vec<u8>> {
    let params = serde_json::json!({"format":"png","fromSurface":true,"captureBeyondViewport":true,
        "clip":{"x":0,"y":y,"width":960,"height":height,"scale":scale}})
    .to_string();
    let json = on_view(window, move |view, tx| {
        let handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, data| {
                let _ = tx.send(status.map(|_| data).map_err(error));
                Ok(())
            }));
        // SAFETY: only the dedicated local export surface is captured. Neither
        // the method nor the capture area is provided by the document.
        unsafe {
            view.controller()
                .CoreWebView2()?
                .CallDevToolsProtocolMethod(
                    &HSTRING::from("Page.captureScreenshot"),
                    &HSTRING::from(params),
                    &handler,
                )
        }
    })?;
    #[derive(serde::Deserialize)]
    struct Screenshot<'a> {
        data: &'a str,
    }
    let encoded: Screenshot = serde_json::from_str(&json).map_err(error)?;
    STANDARD.decode(encoded.data).map_err(error)
}

pub fn long_png(window: &WebviewWindow, path: &Path, height: u32, ratio: f64) -> Result<()> {
    if !(1..=250_000).contains(&height) || !ratio.is_finite() || !(0.25..=10.).contains(&ratio) {
        return Err("文档超出长图尺寸范围，请改用 PDF 导出".into());
    }
    let zoom = if height <= 24000 { 2 } else { 1 };
    let width = 960 * zoom;
    let mut encoder = png::Encoder::new(File::create(path).map_err(error)?, width, height * zoom);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(error)?;
    let mut stream = writer.stream_writer_with_size(128 * 1024).map_err(error)?;
    let mut row = Vec::with_capacity(width as usize * 3);
    // Limit transient memory to one strip even when the document exceeds
    // Chromium's single-canvas height. Reject incomplete strips instead of clipping.
    for y in (0..height).step_by(1536) {
        let rows = (height - y).min(1536);
        let data = tile(window, y, rows, zoom as f64 / ratio)?;
        let mut decoder = png::Decoder::new(Cursor::new(data));
        decoder.set_transformations(png::Transformations::normalize_to_color8());
        let mut reader = decoder.read_info().map_err(error)?;
        let (w, h) = reader.info().size();
        if (w, h) != (width, rows * zoom) {
            return Err(format!(
                "长图尺寸不完整，预期 {}×{}，得到 {w}×{h}",
                width,
                rows * zoom
            ));
        }
        let channels = match reader.output_color_type().0 {
            png::ColorType::Rgb => 3,
            png::ColorType::Rgba => 4,
            _ => return Err("不支持的图像格式".into()),
        };
        for _ in 0..h {
            let pixels = reader.next_row().map_err(error)?.ok_or("长图缺少像素行")?;
            if channels == 3 {
                stream.write_all(pixels.data()).map_err(error)?
            } else {
                row.clear();
                for rgba in pixels.data().chunks_exact(4) {
                    row.extend_from_slice(&rgba[..3]);
                }
                stream.write_all(&row).map_err(error)?;
            }
        }
    }
    stream.finish().map_err(error)?;
    writer.finish().map_err(error)
}
