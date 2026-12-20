use super::{quality, Progress, Result, INVALID, MAX_PIXELS, TOO_LARGE, UNSUPPORTED};
use jpeg_encoder::{ColorType, Encoder, SamplingFactor};
use zune_jpeg::{
    zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions},
    JpegDecoder,
};

fn decoder(bytes: &[u8]) -> JpegDecoder<ZCursor<&[u8]>> {
    let opts = DecoderOptions::default()
        .set_max_width(32_768)
        .set_max_height(32_768)
        .set_strict_mode(true)
        .jpeg_set_out_colorspace(ColorSpace::RGB);
    JpegDecoder::new_with_options(ZCursor::new(bytes), opts)
}

pub fn best(input: &[u8], progress: &mut Progress) -> Result<Option<Vec<u8>>> {
    let mut original = decoder(input);
    original.decode_headers().map_err(|_| INVALID)?;
    let info = original.info().ok_or(INVALID)?;
    let (w, h) = (info.width, info.height);
    if u64::from(w) * u64::from(h) > MAX_PIXELS {
        return Err(TOO_LARGE);
    }
    if info.components != 3
        || !info.gain_map_info.is_empty()
        || info.multi_picture_information.is_some()
    {
        return Err(UNSUPPORTED);
    }
    let pixels = original.decode().map_err(|_| INVALID)?;
    let profile = original.icc_profile();
    let exif = original.exif();
    // Start with a smaller candidate. Increase fidelity only if decoded
    // colour or edge detail falls below the gate. Never downsample dimensions.
    for (step, (quality, sampling)) in [
        (85, SamplingFactor::F_2_2),
        (90, SamplingFactor::F_2_2),
        (93, SamplingFactor::F_2_2),
        (92, SamplingFactor::F_1_1),
        (95, SamplingFactor::F_1_1),
    ]
    .into_iter()
    .enumerate()
    {
        if step % 2 == 0 {
            progress.done += 1;
        }
        progress.check()?;
        let mut encoded = Vec::new();
        let mut encoder = Encoder::new(&mut encoded, quality);
        encoder.set_optimized_huffman_tables(true);
        encoder.set_sampling_factor(sampling);
        if let Some(icc) = &profile {
            encoder.add_icc_profile(icc).map_err(|_| UNSUPPORTED)?;
        }
        if let Some(exif) = exif {
            encoder.add_exif_metadata(exif).map_err(|_| UNSUPPORTED)?;
        }
        encoder
            .encode(&pixels, w, h, ColorType::Rgb)
            .map_err(|_| INVALID)?;
        if encoded.len() >= input.len() {
            continue;
        }
        let mut reader = decoder(&encoded);
        let check = reader.decode().map_err(|_| INVALID)?;
        if pixels.len() != check.len() || reader.exif() != exif || reader.icc_profile() != profile {
            continue;
        }
        if quality::acceptable(w.into(), h.into(), 0.98, |i| {
            let offset = 3 * i;
            (
                [pixels[offset], pixels[offset + 1], pixels[offset + 2]],
                [check[offset], check[offset + 1], check[offset + 2]],
            )
        }) {
            return Ok(Some(encoded));
        }
    }
    Ok(None)
}
