use super::{quality, Progress, Result, INVALID, MAX_PIXELS, TOO_LARGE, UNSUPPORTED};
use libimgquant::RGBA;
use png::{BitDepth, ColorType, Compression, Decoder, Encoder, Filter, Info, Transformations};
use std::{collections::HashMap, io::Cursor};

fn encode(info: Info<'_>, pixels: &[u8], filter: Filter) -> Result<Vec<u8>> {
    let mut result = Vec::new();
    let mut encoder = Encoder::with_info(&mut result, info).map_err(|_| INVALID)?;
    encoder.set_compression(Compression::High);
    encoder.set_filter(filter);
    let mut writer = encoder.write_header().map_err(|_| INVALID)?;
    writer.write_image_data(pixels).map_err(|_| INVALID)?;
    writer.finish().map_err(|_| INVALID)?;
    Ok(result)
}

fn palette(colors: &[RGBA], w: usize, h: usize) -> Option<(Vec<RGBA>, Vec<u8>)> {
    let mut settings = libimgquant::new();
    settings.set_speed(6).ok()?;
    settings.set_quality(78, 96).ok()?;
    let mut img = settings.new_image_borrowed(colors, w, h, 0.0).ok()?;
    let mut result = settings.quantize(&mut img).ok()?;
    let (palette, indices) = result.remapped(&mut img).ok()?;
    if colors
        .iter()
        .zip(&indices)
        .all(|(p, &i)| p.a == palette[i as usize].a)
    {
        return Some((palette, indices));
    }
    // Small UI graphics often have just a few antialiased edge colours.
    // Give those pixels exact RGBA entries and quantize only opaque pixels.
    // If the combined table cannot fit, use the lossless candidate.
    let mut used = HashMap::new();
    let mut exact = Vec::new();
    let mut remapped = Vec::with_capacity(indices.len());
    for (p, i) in colors.iter().zip(indices) {
        let mut color = palette[i as usize];
        if p.a == 255 {
            color.a = 255;
        } else {
            color = *p;
        }
        let index = if let Some(index) = used.get(&color) {
            *index
        } else {
            let index = u8::try_from(exact.len()).ok()?;
            used.insert(color, index);
            exact.push(color);
            index
        };
        remapped.push(index);
    }
    Some((exact, remapped))
}

// Apple screenshots commonly include a Display P3 cICP alongside an ICC
// profile. png 0.18 decodes cICP but does not write it. Preserve the validated
// chunk, including its CRC, before PLTE/IDAT as required by PNG 3.
fn cicp(input: &[u8]) -> Result<&[u8]> {
    let mut rest = input.get(8..).ok_or(INVALID)?;
    while rest.len() >= 12 {
        let len = u32::from_be_bytes(rest[..4].try_into().map_err(|_| INVALID)?) as usize;
        let chunk = rest.get(..len + 12).ok_or(INVALID)?;
        if &chunk[4..8] == b"cICP" && len == 4 {
            return Ok(chunk);
        }
        rest = &rest[chunk.len()..];
    }
    Err(INVALID)
}

pub fn best(input: &[u8], progress: &mut Progress) -> Result<Option<Vec<u8>>> {
    let mut decoder = Decoder::new(Cursor::new(input));
    decoder.set_transformations(Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(|_| INVALID)?;
    let original = reader.info();
    if original.animation_control.is_some()
        || original.bit_depth == BitDepth::Sixteen
        || original.mastering_display_color_volume.is_some()
        || original.content_light_level.is_some()
        || original
            .coding_independent_code_points
            .is_some_and(|c| !matches!(c.transfer_function, 1 | 13))
    {
        return Err(UNSUPPORTED);
    }
    if u64::from(original.width) * u64::from(original.height) > MAX_PIXELS {
        return Err(TOO_LARGE);
    }
    let mut pixels = vec![0u8; reader.output_buffer_size().ok_or(TOO_LARGE)?];
    let frame = reader.next_frame(&mut pixels).map_err(|_| INVALID)?;
    reader.finish().map_err(|_| INVALID)?;
    let mut info = reader.info().clone();
    let restore = info
        .coding_independent_code_points
        .take()
        .map(|_| cicp(input))
        .transpose()?;
    let mut best = compress(info, frame, pixels, input.len(), progress)?;
    if let (Some(data), Some(chunk)) = (&mut best, restore) {
        data.splice(33..33, chunk.iter().copied());
    }
    Ok(best)
}

fn compress(
    mut info: Info<'_>,
    frame: png::OutputInfo,
    pixels: Vec<u8>,
    original_size: usize,
    progress: &mut Progress,
) -> Result<Option<Vec<u8>>> {
    info.color_type = frame.color_type;
    info.bit_depth = frame.bit_depth;
    info.interlaced = false;
    info.palette = None;
    info.trns = None;
    let (w, h) = (info.width as usize, info.height as usize);
    progress.done += 1;
    progress.check()?;
    let lossless = encode(info.clone(), &pixels, Filter::Adaptive)?;
    let mut best = (lossless.len() < original_size).then_some(lossless);
    progress.done += 1;
    progress.check()?;
    // Large, grayscale or high-bit-depth images must not incur the memory
    // cost of an RGBA palette search or have their colour space guessed.
    if w * h > 8_500_000 || !matches!(frame.color_type, ColorType::Rgb | ColorType::Rgba) {
        return Ok(best);
    }
    let rgba: Vec<_> = pixels
        .chunks_exact(frame.color_type.samples())
        .map(|p| RGBA::new(p[0], p[1], p[2], p.get(3).copied().unwrap_or(255)))
        .collect();
    drop(pixels);
    let Some((colors, indices)) = palette(&rgba, w, h) else {
        return Ok(best);
    };
    progress.done += 1;
    progress.check()?;
    // Preserve alpha at every pixel, even on semi-transparent edges.
    if rgba
        .iter()
        .zip(&indices)
        .any(|(p, &i)| p.a != colors[i as usize].a)
    {
        return Ok(best);
    }
    if !quality::acceptable(w, h, 0.993, |i| {
        let a = rgba[i];
        let b = colors[indices[i] as usize];
        if a.a == 0 {
            ([0; 3], [0; 3])
        } else {
            ([a.r, a.g, a.b], [b.r, b.g, b.b])
        }
    }) {
        return Ok(best);
    }
    info.color_type = ColorType::Indexed;
    info.palette = Some(
        colors
            .iter()
            .flat_map(|p| [p.r, p.g, p.b])
            .collect::<Vec<_>>()
            .into(),
    );
    if let Some(last) = colors.iter().rposition(|p| p.a != 255) {
        info.trns = Some(
            colors[..=last]
                .iter()
                .map(|p| p.a)
                .collect::<Vec<_>>()
                .into(),
        );
    }
    let indexed = encode(info, &indices, Filter::NoFilter)?;
    // Prefer identical pixels when the size difference is negligible.
    let threshold = best.as_ref().map_or(original_size, |v| v.len() * 95 / 100);
    if indexed.len() < threshold {
        best = Some(indexed);
    }
    Ok(best)
}
