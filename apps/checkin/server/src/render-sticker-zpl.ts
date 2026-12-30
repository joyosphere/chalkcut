// OpenCV 5.1.0, cv.aruco.DICT_4X4_50, IDs 0..49. White cells are 1, top left first:
// np.packbits(cv.aruco.generateImageMarker(family, id, 6)[1:5, 1:5] != 0).tobytes().hex()
const whiteMasks = [
  0xb532, 0x0f9a, 0x332d, 0x9946, 0x549e, 0x79cd, 0x9e2e, 0xc4f2, 0xfeda, 0xcf56,
  0xf991, 0x11a7, 0x0eb7, 0x2a0f, 0x24b1, 0x263e, 0x4665, 0x6600, 0x6c5e, 0x76af,
  0x868b, 0xb02b, 0xccd5, 0xdd82, 0xfe47, 0x9471, 0xace4, 0xa554, 0x2123, 0x346f,
  0x4415, 0x57b2, 0x9ecf, 0xf0cb, 0x08ae, 0x0929, 0x1875, 0x04ff, 0x0df6, 0x1c5a,
  0x1718, 0x2a28, 0x328c, 0x38b2, 0x24e8, 0x2eeb, 0x2d3f, 0x4b64, 0x502e, 0x5013,
];

function markerGraphic(whiteMask: number) {
  // ^GFA uses set bits for black. A 56-dot cell spans seven whole bytes.
  const cellDots = 56;
  const black = 'FF'.repeat(cellDots / 8);
  const white = '00'.repeat(cellDots / 8);
  const bytesPerRow = 6 * cellDots / 8;
  const border = black.repeat(6 * cellDots);
  let hex = border;
  for (let y = 0; y < 4; y++) {
    let row = black;
    for (let x = 0; x < 4; x++) {
      const bit = 15 - (y * 4 + x);
      row += (whiteMask & (1 << bit)) !== 0 ? white : black;
    }
    hex += (row + black).repeat(cellDots);
  }
  hex += border;
  const bytes = hex.length / 2;
  return `^GFA,${bytes},${bytes},${bytesPerRow},${hex}^FS`;
}

export function renderStickerZpl({ markerId, qrCode }: { markerId: number; qrCode: string }): string {
  if (!Number.isInteger(markerId) || markerId < 0 || markerId >= whiteMasks.length) {
    throw new RangeError('Invalid marker ID');
  }
  if (typeof qrCode !== 'string' || qrCode.length !== 32 || /[^0-9a-f]/.test(qrCode)) {
    throw new TypeError('Invalid QR code');
  }

  // Trial stock: 100 x 60 mm at 8 dots/mm. Leave 56 dots around the marker and 4 modules around the QR.
  return '^XA^PW800^LL480' +
    `^FO56,72${markerGraphic(whiteMasks[markerId])}` +
    `^FO504,112^BQN,2,8^FDMA,${qrCode}^FS^XZ`;
}
