"""Cut the user's approved sheet without regenerating or redrawing Pupu.

User explicitly requested original-image slicing. RGB inside opaque parts is
retained exactly; only the warm background is converted to alpha. Requires Pillow
and numpy. Each state has the same canvas and foot baseline, with no rescaling.
"""
from pathlib import Path
import json
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'assets/design/pupu-approved-reference.png'
OUT = ROOT / 'assets/design/pupu-states'
BOXES = {
    'idle': (0, 65, 512, 425),
    'listen': (512, 65, 1024, 425),
    'think': (1024, 65, 1536, 425),
    'happy': (0, 540, 512, 900),
    'sleep': (512, 540, 1024, 900),
}

def main():
    source = Image.open(SOURCE).convert('RGB')
    assert source.size == (1536, 1024), 'Review crop bounds for a new source size'
    OUT.mkdir(parents=True, exist_ok=True)
    details = {}
    for name, box in BOXES.items():
        rgb = np.asarray(source.crop(box)).astype(np.float32)
        # All character pixels are blue/navy; the source background is warm.
        # Preserve original opaque RGB and softly unmatte the narrow contour.
        chroma = rgb[:, :, 2] - rgb[:, :, 0]
        # Extract the connected saturated-blue body, then fill enclosed face
        # holes. This excludes the cool floor shadow, which is background too.
        seed = ((chroma > 60) & ((rgb[:, :, 1] - rgb[:, :, 0]) > 38))
        connected = Image.fromarray((seed * 255).astype(np.uint8)).copy()
        ImageDraw.floodfill(connected, (256, 250), 128, thresh=0)
        silhouette = Image.fromarray((np.asarray(connected) == 128).astype(np.uint8) * 255)
        outside = silhouette.copy()
        ImageDraw.floodfill(outside, (0, 0), 128, thresh=0)
        solid = np.asarray(outside) != 128
        silhouette = Image.fromarray(solid.astype(np.uint8) * 255)
        rim = np.asarray(silhouette.filter(ImageFilter.MaxFilter(3))) > 0
        alpha = np.where(solid, 1, np.clip((chroma - 8) / 36, 0, 1) * rim)
        rgba = np.zeros((*rgb.shape[:2], 4), dtype=np.uint8)
        bg = np.median(rgb[chroma < -1], axis=0)
        edge = (alpha > 0) & (alpha < 1)
        clean = rgb.copy()
        clean[edge] = (rgb[edge] - (1 - alpha[edge, None]) * bg) / alpha[edge, None]
        rgba[:, :, :3] = np.clip(np.rint(clean), 0, 255).astype(np.uint8)
        rgba[:, :, 3] = np.rint(alpha * 255).astype(np.uint8)
        rgba[alpha == 0, :3] = 0
        solid_y, solid_x = np.where(alpha >= 1)
        left, right = int(solid_x.min()), int(solid_x.max()) + 1
        bottom = int(solid_y.max()) + 1
        dx = (480 - (right - left)) // 2 - left
        dy = 340 - bottom
        canvas = Image.new('RGBA', (480, 360))
        canvas.paste(Image.fromarray(rgba), (dx, dy))
        canvas.save(OUT / f'{name}.png')
        # Every fully opaque character pixel must remain an original source pixel.
        assert np.array_equal(rgba[alpha >= 1, :3], rgb[alpha >= 1].astype(np.uint8))
        details[name] = {'source_crop': box, 'offset': [dx, dy], 'opaque_rgb_unchanged': True}
    (OUT / 'source-map.json').write_text(json.dumps(details, indent=2) + '\n')
    print('Five original-image sprites exported; opaque RGB preserved exactly.')

if __name__ == '__main__':
    main()
