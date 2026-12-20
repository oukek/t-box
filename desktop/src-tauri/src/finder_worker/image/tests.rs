use super::*;
use ::png::{BitDepth, ColorType, Compression, Decoder, Encoder, Info, Transformations};
use std::io::Cursor;
use zune_jpeg::{zune_core::bytestream::ZCursor, JpegDecoder};

const ICC: &[u8] = b"fixture profile for checking byte preservation";
const EXIF: &[u8] = b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";

fn progress() -> Progress {
    Progress::new(|_, _| true)
}

fn sample_png() -> (Vec<u8>, Vec<u8>) {
    let mut info = Info::with_size(128, 128);
    info.color_type = ColorType::Rgba;
    info.icc_profile = Some(ICC.into());
    info.exif_metadata = Some(EXIF.into());
    let pixels: Vec<u8> = (0..128 * 128)
        .flat_map(|i| {
            let x = (i % 128) as u8;
            let y = (i / 128) as u8;
            match x {
                0..=4 => [0, 70, 145, x * 40],
                _ => [x + 50, y / 4 + 35, 220, 255],
            }
        })
        .collect();
    let mut bytes = Vec::new();
    let mut encoder = Encoder::with_info(&mut bytes, info).unwrap();
    encoder.set_compression(Compression::NoCompression);
    let mut writer = encoder.write_header().unwrap();
    writer
        .write_chunk(::png::chunk::cICP, &[12, 13, 0, 1])
        .unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    (bytes, pixels)
}

#[test]
fn png_preserves_p3_exif_and_each_alpha_even_at_antialiased_edges() {
    let (bytes, original) = sample_png();
    let candidate = png::best(&bytes, &mut progress()).unwrap().unwrap();
    assert!(candidate.len() < bytes.len() / 2);
    let mut decoder = Decoder::new(Cursor::new(candidate));
    decoder.set_transformations(Transformations::EXPAND);
    let mut reader = decoder.read_info().unwrap();
    let mut result = vec![0; reader.output_buffer_size().unwrap()];
    let frame = reader.next_frame(&mut result).unwrap();
    reader.finish().unwrap();
    assert_eq!(
        (frame.width, frame.height, frame.color_type),
        (128, 128, ColorType::Rgba)
    );
    assert_eq!(reader.info().icc_profile.as_deref(), Some(ICC));
    assert_eq!(reader.info().exif_metadata.as_deref(), Some(EXIF));
    let cicp = reader.info().coding_independent_code_points.unwrap();
    assert_eq!((cicp.color_primaries, cicp.transfer_function), (12, 13));
    assert!(original
        .chunks_exact(4)
        .zip(result.chunks_exact(4))
        .all(|(a, b)| a[3] == b[3]));
}

#[test]
fn jpeg_preserves_orientation_icc_and_full_resolution() {
    let pixels: Vec<u8> = (0..128 * 96)
        .flat_map(|i| {
            let x = (i % 128) as u8;
            let y = (i / 128) as u8;
            [x + 45, y + 76, x + y]
        })
        .collect();
    let mut bytes = Vec::new();
    let mut writer = jpeg_encoder::Encoder::new(&mut bytes, 100);
    writer.add_icc_profile(ICC).unwrap();
    writer.add_exif_metadata(EXIF).unwrap();
    writer
        .encode(&pixels, 128, 96, jpeg_encoder::ColorType::Rgb)
        .unwrap();
    let candidate = jpeg::best(&bytes, &mut progress()).unwrap().unwrap();
    assert!(candidate.len() < bytes.len());
    let mut reader = JpegDecoder::new(ZCursor::new(&candidate));
    let decoded = reader.decode().unwrap();
    assert_eq!(decoded.len(), pixels.len());
    assert_eq!(reader.dimensions(), Some((128, 96)));
    assert_eq!(reader.exif().map(Vec::as_slice), Some(EXIF));
    assert_eq!(reader.icc_profile().as_deref(), Some(ICC));
    assert!(png::best(&bytes, &mut progress()).is_err());
}

#[test]
fn rejects_animation_high_depth_hdr_incomplete_and_oversized_images() {
    for (depth, animate, hdr) in [
        (BitDepth::Sixteen, false, false),
        (BitDepth::Eight, true, false),
        (BitDepth::Eight, false, true),
    ] {
        let mut bytes = Vec::new();
        let mut encoder = Encoder::new(&mut bytes, 1, 1);
        encoder.set_depth(depth);
        if animate {
            encoder.set_animated(1, 0).unwrap();
        }
        let mut writer = encoder.write_header().unwrap();
        if hdr {
            writer
                .write_chunk(::png::chunk::cICP, &[9, 16, 0, 1])
                .unwrap();
        }
        writer
            .write_image_data(if depth == BitDepth::Sixteen {
                &[0, 0]
            } else {
                &[0]
            })
            .unwrap();
        writer.finish().unwrap();
        assert_eq!(
            png::best(&bytes, &mut progress()).unwrap_err().0,
            UNSUPPORTED.0
        );
    }
    let mut bytes = Vec::new();
    let mut writer = Encoder::new(&mut bytes, 5000, 5000).write_header().unwrap();
    writer.write_chunk(::png::chunk::IDAT, &[]).unwrap();
    drop(writer);
    assert_eq!(
        png::best(&bytes, &mut progress()).unwrap_err().0,
        TOO_LARGE.0
    );
    let (bytes, _) = sample_png();
    assert!(png::best(&bytes[..bytes.len() / 2], &mut progress()).is_err());
    assert!(jpeg::best(&bytes, &mut progress()).is_err());
}

#[test]
fn mixed_batch_leaves_originals_and_collisions_intact_and_skips_small_savings() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let good = root.join("截图.PNG");
    let invalid = root.join("伪装.jpeg");
    let tiny = root.join("小图.png");
    let existing = root.join("截图-压缩.PNG");
    let (png, _) = sample_png();
    fs::write(&good, &png).unwrap();
    fs::write(&invalid, &png).unwrap();
    fs::write(&existing, b"keep").unwrap();
    let mut bytes = Vec::new();
    let mut writer = Encoder::new(&mut bytes, 1, 1).write_header().unwrap();
    writer.write_image_data(&[42]).unwrap();
    writer.finish().unwrap();
    fs::write(&tiny, bytes).unwrap();
    let output = optimize(vec![good.clone(), invalid.clone(), tiny], &mut progress()).unwrap();
    assert_eq!((output.unchanged, output.skipped), (1, 1));
    assert_eq!(output.paths, vec![root.join("截图-压缩 2.PNG")]);
    assert_eq!(
        output.saved + fs::metadata(&output.paths[0]).unwrap().len(),
        png.len() as u64
    );
    assert_eq!(fs::read(&good).unwrap(), png);
    assert_eq!(fs::read(&invalid).unwrap(), png);
    assert_eq!(fs::read(&existing).unwrap(), b"keep");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 5);
    assert!(optimize(vec![good; 101], &mut progress()).is_err());
    fs::File::create(&invalid)
        .unwrap()
        .set_len(MAX_BYTES + 1)
        .unwrap();
    assert_eq!(one(&invalid, &mut progress()).unwrap_err().0, TOO_LARGE.0);
}

#[test]
fn local_text_damage_cannot_hide_in_a_high_global_average() {
    assert!(quality::acceptable(513, 517, 0.99, |_| ([20; 3], [20; 3])));
    assert!(!quality::acceptable(513, 517, 0.99, |i| {
        (
            [20; 3],
            if i % 513 < 8 && i / 513 < 8 {
                [220; 3]
            } else {
                [20; 3]
            },
        )
    }));
}
