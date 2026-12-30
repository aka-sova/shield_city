import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';

/** Kinds of shops, in Hebrew: café, bakery, falafel, pharmacy, grocery, ... No real names or brands. */
const WORDS = [
  'קפה', 'מאפייה', 'פלאפל', 'בית מרקחת', 'מכולת', 'פיצה', 'גלידה', 'ספרים',
  'פרחים', 'מספרה', 'אופטיקה', 'חומוס', 'בגדים', 'נעליים', 'מסעדה', 'בנק',
  'קיוסק', 'יין וגבינות', 'תכשיטים', 'צעצועים', 'שווארמה', 'מיצים', 'אופניים', 'דואר',
];
export const SIGN_COUNT = WORDS.length;
export const SIGN_ROWS = WORDS.length / 2;

/** All shop signs in one picture: two columns, white letters on black. */
export function createSignTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#000';
  c.fillRect(0, 0, 1024, 1024);
  c.fillStyle = '#fff';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.direction = 'rtl';
  c.font = `700 ${Math.floor((1024 / SIGN_ROWS) * 0.74)}px Arial, "Segoe UI", sans-serif`;
  WORDS.forEach((word, i) => {
    c.fillText(word, 256 + (i % 2) * 512, (Math.floor(i / 2) + 0.53) * (1024 / SIGN_ROWS), 470);
  });
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  return texture;
}
