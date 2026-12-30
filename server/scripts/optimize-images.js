import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ARTIFACT_DIR = '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/b4ec5ff9-ef17-41e2-898e-9d89617126b4';
const ASSETS_DIR = path.resolve('public/assets');
const ICONS_DIR = path.resolve('public/icons');

fs.mkdirSync(ASSETS_DIR, { recursive: true });
fs.mkdirSync(ICONS_DIR, { recursive: true });

async function buildAssets() {
  const heroSrc = path.join(ARTIFACT_DIR, 'paras_hero_classroom_1798545001168.jpg');
  const notesSrc = path.join(ARTIFACT_DIR, 'paras_study_notes_1798545021821.jpg');
  const iconSrc = path.join(ARTIFACT_DIR, 'paras_app_icon_1798545002092.jpg');

  // Hero classroom responsive WebP + fallback JPG
  await sharp(heroSrc)
    .resize({ width: 1280, withoutEnlargement: true })
    .webp({ quality: 82, effort: 5 })
    .toFile(path.join(ASSETS_DIR, 'hero-classroom.webp'));
  await sharp(heroSrc)
    .resize({ width: 640, withoutEnlargement: true })
    .webp({ quality: 78, effort: 5 })
    .toFile(path.join(ASSETS_DIR, 'hero-classroom-sm.webp'));
  await sharp(heroSrc)
    .resize({ width: 1024, withoutEnlargement: true })
    .jpeg({ quality: 80, progressive: true })
    .toFile(path.join(ASSETS_DIR, 'hero-classroom.jpg'));

  // Study notes card WebP + fallback JPG
  await sharp(notesSrc)
    .resize({ width: 800, withoutEnlargement: true })
    .webp({ quality: 82, effort: 5 })
    .toFile(path.join(ASSETS_DIR, 'study-notes.webp'));
  await sharp(notesSrc)
    .resize({ width: 800, withoutEnlargement: true })
    .jpeg({ quality: 80, progressive: true })
    .toFile(path.join(ASSETS_DIR, 'study-notes.jpg'));

  // App logo WebP + PWA icons (exact sizes, zero distortion)
  await sharp(iconSrc)
    .resize(128, 128)
    .webp({ quality: 90 })
    .toFile(path.join(ASSETS_DIR, 'paras-logo.webp'));

  for (const size of [72, 96, 128, 144, 152, 192, 384, 512]) {
    await sharp(iconSrc)
      .resize(size, size)
      .png({ compressionLevel: 9 })
      .toFile(path.join(ICONS_DIR, `icon-${size}x${size}.png`));
  }

  // Maskable icon with safe-zone padding matching emerald background
  await sharp(iconSrc)
    .resize(390, 390)
    .extend({
      top: 61,
      bottom: 61,
      left: 61,
      right: 61,
      background: { r: 15, g: 81, b: 50, alpha: 1 },
    })
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICONS_DIR, 'maskable-512x512.png'));

  await sharp(iconSrc)
    .resize(180, 180)
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICONS_DIR, 'apple-touch-icon.png'));

  const files = [...fs.readdirSync(ASSETS_DIR), ...fs.readdirSync(ICONS_DIR)];
  console.log('Generated optimized WebP assets & PWA icons:', files.length, 'files');
  for (const f of fs.readdirSync(ASSETS_DIR)) {
    const stat = fs.statSync(path.join(ASSETS_DIR, f));
    console.log(`  assets/${f}: ${(stat.size / 1024).toFixed(1)} KB`);
  }
}

buildAssets().catch((err) => {
  console.error(err);
  process.exit(1);
});
