/*!
  SPDX-FileCopyrightText: 2013 Lovell Fuller and others
  SPDX-License-Identifier: Apache-2.0
*/

const { suite, test } = require('node:test');

const zlib = require('node:zlib');

const sharp = require('../../');
const fixtures = require('../fixtures');

// revizly: a flat 16x16 RGB PNG of `rgb` whose colour space is signalled only by a cICP chunk
const cicpPng = async (rgb, primaries, transfer) => {
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } })
    .png()
    .toBuffer();
  const body = Buffer.from([...Buffer.from('cICP'), primaries, transfer, 0, 1]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  const chunk = Buffer.concat([Buffer.from([0, 0, 0, 4]), body, crc]);
  const ihdrEnd = 8 + 8 + 13 + 4;
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)]);
};

// BT.2020 primaries with the BT.709/BT.2020 transfer -> sRGB
const bt2020ToSrgb = (rgb) => {
  const lin = (v) => { v /= 255; return v < 0.081 ? v / 4.5 : ((v + 0.099) / 1.099) ** (1 / 0.45); };
  const m = [[1.6605, -0.5876, -0.0728], [-0.1246, 1.1329, -0.0083], [-0.0182, -0.1006, 1.1187]];
  const enc = (l) => { l = Math.min(1, Math.max(0, l)); return 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055); };
  const l = rgb.map(lin);
  return m.map((row) => enc(row[0] * l[0] + row[1] * l[1] + row[2] * l[2]));
};

suite('Colour space conversion', () => {
  test('revizly: CICP-only BT.2020 input is converted to sRGB, no cICP written', async (t) => {
    const rgb = [100, 180, 60];
    const input = await cicpPng(rgb, 9, 14);
    const want = bt2020ToSrgb(rgb);
    for (const format of ['png', 'jpeg', 'webp']) {
      const out = await sharp(input).resize(8).toFormat(format, { quality: 100 }).toBuffer();
      if (format === 'png') {
        t.assert.strictEqual(out.includes(Buffer.from('cICP')), false);
      }
      const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
      for (let c = 0; c < 3; c++) {
        t.assert.ok(Math.abs(data[c] - want[c]) <= 4, `${format}: got ${[...data.subarray(0, 3)]}, want ${want}`);
      }
    }
  });

  test('revizly: sRGB-signalled CICP input is unchanged', async (t) => {
    const out = await sharp(await cicpPng([100, 180, 60], 1, 13)).resize(8).png().toBuffer();
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    t.assert.deepStrictEqual([...data.subarray(0, 3)], [100, 180, 60]);
  });

  test('To greyscale', async (t) => {
    t.plan(1);
    const { info } = await sharp(fixtures.inputJpg)
      .resize(8)
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual(info.channels, 1);
  });

  test('Not to greyscale', async (t) => {
    t.plan(1);
    const { info } = await sharp(fixtures.inputJpg)
      .resize(320, 240)
      .greyscale(false)
      .raw()
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual(info.channels, 3);
  });

  test('Greyscale with single channel output', async (t) => {
    t.plan(4);
    const { data, info } = await sharp(fixtures.inputJpg)
      .resize(320, 240)
      .greyscale()
      .toColourspace('b-w')
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual(1, info.channels);
    t.assert.strictEqual(320, info.width);
    t.assert.strictEqual(240, info.height);
    await t.assert.doesNotReject(() => fixtures.assertSimilar(fixtures.expected('output.greyscale-single.jpg'), data));
  });

  test('From 1-bit TIFF to sRGB WebP', async (t) => {
    t.plan(1);
    const data = await sharp(fixtures.inputTiff)
      .resize(8, 8)
      .webp()
      .toBuffer();

    const { format } = await sharp(data).metadata();
    t.assert.strictEqual(format, 'webp');
  });

  test('From CMYK to sRGB', async (t) => {
    t.plan(3);
    const { data, info } = await sharp(fixtures.inputJpgWithCmykProfile)
      .resize(320)
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual(true, data.length > 0);
    t.assert.strictEqual('jpeg', info.format);
    t.assert.strictEqual(320, info.width);
  });

  test('From CMYK to sRGB with white background, not yellow', async (t) => {
    t.plan(4);
    const { data, info } = await sharp(fixtures.inputJpgWithCmykProfile)
      .resize(320, 240, {
        fit: sharp.fit.contain,
        background: 'white'
      })
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual('jpeg', info.format);
    t.assert.strictEqual(320, info.width);
    t.assert.strictEqual(240, info.height);
    await t.assert.doesNotReject(() => fixtures.assertSimilar(fixtures.expected('colourspace.cmyk.jpg'), data));
  });

  test('From profile-less CMYK to sRGB', async (t) => {
    t.plan(3);
    const { data, info } = await sharp(fixtures.inputJpgWithCmykNoProfile)
      .resize(320)
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual('jpeg', info.format);
    t.assert.strictEqual(320, info.width);
    await t.assert.doesNotReject(() => fixtures.assertSimilar(fixtures.expected('colourspace.cmyk-without-profile.jpg'), data));
  });

  test('Profile-less CMYK roundtrip', async (t) => {
    t.plan(1);
    const [c, m, y, k] = await sharp(fixtures.inputJpgWithCmykNoProfile)
      .pipelineColourspace('cmyk')
      .toColourspace('cmyk')
      .raw()
      .toBuffer();

    t.assert.deepStrictEqual(
      { c, m, y, k },
      { c: 55, m: 27, y: 0, k: 0 }
    );
  });

  test('CMYK profile to CMYK profile conversion using perceptual intent', async (t) => {
    t.plan(1);
    const data = await sharp(fixtures.inputTiffFogra)
      .resize(320, 240)
      .toColourspace('cmyk')
      .pipelineColourspace('cmyk')
      .withIccProfile(fixtures.path('XCMYK 2017.icc'))
      .raw()
      .toBuffer();

    const [c, m, y, k] = data;
    t.assert.deepStrictEqual(
      { c, m, y, k },
      { c: 1, m: 239, y: 227, k: 5 }
    );
  });

  test('CMYK profile to CMYK profile with negate', async (t) => {
    t.plan(4);
    const { data, info } = await sharp(fixtures.inputTiffFogra)
      .resize(320, 240)
      .toColourspace('cmyk')
      .pipelineColourspace('cmyk')
      .withIccProfile(fixtures.path('XCMYK 2017.icc'))
      .negate()
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual('tiff', info.format);
    t.assert.strictEqual(320, info.width);
    t.assert.strictEqual(240, info.height);
    await t.assert.doesNotReject(() => fixtures.assertSimilar(
      fixtures.expected('colourspace.cmyk-to-cmyk-negated.tif'),
      data,
      { threshold: 0 }
    ));
  });

  test('From sRGB with RGB16 pipeline, resize with gamma, to sRGB', async (t) => {
    t.plan(2);
    const { data, info } = await sharp(fixtures.inputPngGradients)
      .pipelineColourspace('rgb16')
      .resize(320)
      .gamma()
      .toColourspace('srgb')
      .toBuffer({ resolveWithObject: true });
    t.assert.strictEqual(320, info.width);
    await t.assert.doesNotReject(() => fixtures.assertSimilar(fixtures.expected('colourspace-gradients-gamma-resize.png'), data, {
      threshold: 0
    }));
  });

  test('Convert P3 to sRGB', async (t) => {
    t.plan(3);
    const [r, g, b] = await sharp(fixtures.inputPngP3)
      .raw()
      .toBuffer();
    t.assert.strictEqual(r, 255);
    t.assert.strictEqual(g, 0);
    t.assert.strictEqual(b, 0);
  });

  test('Convert 16-bit P3 to 8-bit sRGB', async (t) => {
    t.plan(3);
    const input = await sharp(fixtures.inputPngP3)
      .toColourspace('rgb16')
      .withIccProfile('p3')
      .png()
      .toBuffer();
    const [r, g, b] = await sharp(input)
      .raw()
      .toBuffer();
    t.assert.strictEqual(r, 254);
    t.assert.strictEqual(g, 6);
    t.assert.strictEqual(b, 3);
  });

  test('Passthrough P3', async (t) => {
    t.plan(3);
    const [r, g, b] = await sharp(fixtures.inputPngP3)
      .withMetadata({ icc: 'p3' })
      .raw()
      .toBuffer();
    t.assert.strictEqual(r, 234);
    t.assert.strictEqual(g, 51);
    t.assert.strictEqual(b, 34);
  });

  suite('Device-independent pipeline colourspace', async () => {
    const size = 64;
    const data = Buffer.alloc(size * size * 3);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 3;
        data.fill((x + y) % 2 ? 255 : 0, i, i + 3);
      }
    }
    const chequerboard = await sharp(data, { raw: { width: size, height: size, channels: 3 } })
      .png()
      .withIccProfile('p3')
      .toBuffer();

    for (const [space, expected] of [['srgb', 128], ['rgb16', 128], ['scrgb', 188], ['xyz', 188]]) {
      test(`Reduces a profiled image in ${space}`, async (t) => {
        t.plan(1);
        const data = await sharp(chequerboard)
          .pipelineColourspace(space)
          .resize(8)
          .raw()
          .toBuffer();
        const mean = data.reduce((sum, value) => sum + value, 0) / data.length;
        t.assert.ok(Math.abs(mean - expected) <= 1, `expected ~${expected}, saw ${mean.toFixed(2)}`);
      });
    }

    const swatch = sharp(Buffer.from([200, 60, 30]), { raw: { width: 1, height: 1, channels: 3 } }).png()
    const swatchNarrowGamut = await swatch.toBuffer();
    const swatchWideGamut = await swatch.withIccProfile('p3').toBuffer();

    for (const space of ['scrgb', 'xyz', 'yxy', 'lab', 'labs', 'lch']) {
      test(`Applies the embedded profile in ${space}`, async (t) => {
        t.plan(3);
        const render = (swatch) => sharp(swatch)
          .pipelineColourspace(space)
          .raw()
          .toBuffer();
        const [r1, g1, b1] = await render(swatchNarrowGamut);
        const [r2, g2, b2] = await render(swatchWideGamut);
        t.assert.ok(Math.abs(r2 - r1) < 5);
        t.assert.ok(Math.abs(g2 - g1) < 1);
        t.assert.ok(Math.abs(b2 - b1) < 3);
      });
    }

    test('Keeps the P3 working profile in rgb16', async (t) => {
      t.plan(3);
      const [r, g, b] = await sharp(fixtures.inputPngP3)
        .pipelineColourspace('rgb16')
        .withIccProfile('p3')
        .raw()
        .toBuffer();
      t.assert.strictEqual(r, 242);
      t.assert.strictEqual(g, 0);
      t.assert.strictEqual(b, 0);
    });

    test('Ignores the input profile regardless of pipeline colourspace', async (t) => {
      t.plan(1);
      const render = (space) => sharp(fixtures.inputPngP3, { ignoreIcc: true })
        .pipelineColourspace(space)
        .withIccProfile('srgb')
        .raw()
        .toBuffer();
      const [r1, g1, b1] = await render('srgb');
      const [r2, g2, b2] = await render('scrgb');
      t.assert.deepStrictEqual([r1, g1, b1], [r2, g2, b2]);
    });

    test('Passthrough P3 without gamut loss', async (t) => {
      t.plan(3);
      const [r, g, b] = await sharp(fixtures.inputPngP3)
        .pipelineColourspace('scrgb')
        .withIccProfile('p3')
        .raw()
        .toBuffer();
      t.assert.strictEqual(r, 241);
      t.assert.strictEqual(g, 0);
      t.assert.strictEqual(b, 0);
    });
  });

  test('Invalid pipelineColourspace input', (t) => {
    t.plan(1);
    t.assert.throws(() => {
      sharp(fixtures.inputJpg)
        .pipelineColorspace(null);
    }, /Expected string for colourspace but received null of type object/);
  });

  test('Invalid toColourspace input', (t) => {
    t.plan(1);
    t.assert.throws(() => {
      sharp(fixtures.inputJpg)
        .toColourspace(null);
    });
  });
});
