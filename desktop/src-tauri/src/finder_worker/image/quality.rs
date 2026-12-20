/// Compare 8×8 blocks of the decoded candidates. A whole-image mean alone
/// can hide a badly damaged patch of text in a mostly blank screenshot.
pub fn acceptable(
    width: usize,
    height: usize,
    minimum: f64,
    pair: impl Fn(usize) -> ([u8; 3], [u8; 3]),
) -> bool {
    let mut score = 0.0;
    let mut weak = 0usize;
    let mut count = 0usize;
    for row in (0..height).step_by(8) {
        for col in (0..width).step_by(8) {
            let mut sums = [[0u32; 5]; 3];
            let mut n = 0.0;
            for y in row..(row + 8).min(height) {
                for x in col..(col + 8).min(width) {
                    let (a, b) = pair(y * width + x);
                    n += 1.0;
                    for c in 0..3 {
                        let (u, v) = (u32::from(a[c]), u32::from(b[c]));
                        let s = &mut sums[c];
                        s[0] += u;
                        s[1] += v;
                        s[2] += u * u;
                        s[3] += v * v;
                        s[4] += u * v;
                    }
                }
            }
            let mut block = 0.0;
            for sum in sums {
                let [u, v, uu, vv, uv] = sum.map(|s| s as f64 / n);
                let luminance = (2.0 * u * v + 6.5025) / (u * u + v * v + 6.5025);
                let structure =
                    (2.0 * (uv - u * v) + 58.5225) / (uu - u * u + vv - v * v + 58.5225);
                block += luminance * structure / 3.0;
            }
            if block < 0.65 {
                return false;
            }
            if block < 0.90 {
                weak += 1;
            }
            score += block;
            count += 1;
        }
    }
    count > 0 && weak * 100 <= count && score >= minimum * count as f64
}
