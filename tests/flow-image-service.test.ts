import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  FLOW_IMAGE_MODEL_NAME,
  buildFlowImageDirective,
  flowImageModelName,
} from '../src/services/flow-image-service.js';

// Model gambar Flow ditentukan directive teks di akhir prompt (otomasi tidak
// mengklik seleksi model di UI). Tes ini mengunci nama model utama dan
// ketiga varian directive supaya ganti model tidak diam-diam regresi.

test('model gambar Flow utama adalah Nano Banana 3', () => {
  assert.equal(FLOW_IMAGE_MODEL_NAME, 'Nano Banana 3');
  assert.equal(flowImageModelName({}), 'Nano Banana 3');
});

test('directive tanpa referensi menyebut Nano Banana 3', () => {
  assert.equal(
    buildFlowImageDirective('  kucing astronot di bulan  ', 0),
    'kucing astronot di bulan (generate image with Nano Banana 3)',
  );
});

test('directive satu referensi menyebut Nano Banana 3', () => {
  assert.equal(
    buildFlowImageDirective('jadikan gaya anime', 1),
    'Using the uploaded reference image, jadikan gaya anime (generate image with Nano Banana 3)',
  );
});

test('directive multi referensi menyebut jumlah dan Nano Banana 3', () => {
  assert.equal(
    buildFlowImageDirective('gabungkan keduanya', 3),
    'Using all 3 uploaded reference images, gabungkan keduanya (generate image with Nano Banana 3)',
  );
});

test('env FLOW_IMAGE_MODEL mengoverride nama model directive', () => {
  assert.equal(flowImageModelName({ FLOW_IMAGE_MODEL: 'Nano Banana 4' }), 'Nano Banana 4');
  assert.equal(flowImageModelName({ FLOW_IMAGE_MODEL: '   ' }), 'Nano Banana 3');
  assert.equal(
    buildFlowImageDirective('tes', 0, flowImageModelName({ FLOW_IMAGE_MODEL: 'Nano Banana 4' })),
    'tes (generate image with Nano Banana 4)',
  );
});
