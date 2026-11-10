"""Export the approved natural-arm family for native rendering.

Source art is generated with built-in imagegen. This reproducible asset-prep step
registers the frames, protects interior artwork, extracts face landmarks and
creates native cubic contours plus opaque color bleed. Requires Pillow, numpy,
contourpy. No source-specific hand patches or hand-painted replacement faces.
"""
from pathlib import Path
import json
from collections import deque
import numpy as np
import contourpy
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / 'assets/design/pupu-source'
OUT = ROOT / 'assets/design/pupu-states'
SIZE = (480, 360)


def gaussian(values, sigma=5.0):
    radius = int(np.ceil(sigma * 3))
    x = np.arange(-radius, radius + 1, dtype=np.float32)
    weights = np.exp(-x*x/(2*sigma*sigma)); weights /= weights.sum()
    result = values.astype(np.float32)
    for axis in (0, 1):
        padding = [(0,0)] * result.ndim; padding[axis] = (radius,radius)
        padded = np.pad(result, padding, mode='constant')
        output = np.zeros_like(result)
        for index, weight in enumerate(weights):
            section = [slice(None)] * result.ndim
            section[axis] = slice(index,index+result.shape[axis])
            output += weight*padded[tuple(section)]
        result = output
    return result


def main_component(mask):
    yy, xx = np.where(mask)
    assert len(xx), 'No character foreground found'
    index = np.argmin((xx-mask.shape[1]/2)**2+(yy-mask.shape[0]*.60)**2)
    marked = Image.fromarray(mask.astype(np.uint8)*255).copy()
    ImageDraw.floodfill(marked,(int(xx[index]),int(yy[index])),128,thresh=0)
    component = np.asarray(marked)==128
    filled = Image.fromarray(component.astype(np.uint8)*255).copy()
    ImageDraw.floodfill(filled,(0,0),128,thresh=0)
    return np.asarray(filled)!=128


def outline(coverage):
    # Work from coverage, rather than a new hard threshold at each output pixel.
    raw = max(contourpy.contour_generator(z=coverage).lines(.5),key=len)
    distance = np.r_[0,np.cumsum(np.hypot(*np.diff(raw,axis=0).T))]
    total = distance[-1]; sample=np.arange(0,total,.5)
    points=np.column_stack([np.interp(sample,distance,raw[:,axis]) for axis in (0,1)])
    offsets=np.arange(-12,13);weights=np.exp(-.5*(offsets*.5/1.8)**2);weights/=weights.sum()
    points=sum(w*np.roll(points,int(k),axis=0) for k,w in zip(offsets,weights))
    controls=np.column_stack([np.interp(np.arange(0,total,8),np.r_[sample,total],
        np.r_[points[:,axis],points[0,axis]]) for axis in (0,1)])
    curves=[];polygon=[]
    for i,start in enumerate(controls):
        prev,end,nxt=controls[(i-1)%len(controls)],controls[(i+1)%len(controls)],controls[(i+2)%len(controls)]
        c1=start+(end-prev)/6;c2=end-(nxt-start)/6
        curves.append(np.r_[c1,c2,end].round(4).tolist())
        for t in np.arange(0,1,1/16):
            polygon.append((1-t)**3*start+3*(1-t)**2*t*c1+3*(1-t)*t*t*c2+t**3*end)
    mask=Image.new('L',(SIZE[0]*8,SIZE[1]*8))
    ImageDraw.Draw(mask).polygon([tuple(p*8) for p in polygon],fill=255)
    alpha=np.asarray(mask.resize(SIZE,Image.Resampling.LANCZOS)).copy()
    data={'start':controls[0].round(4).tolist(),'curves':curves}
    return data,alpha


def eye_rects(rgb, solid, frame):
    if frame in ('happy','sleep'): return []
    yy,xx=np.indices(solid.shape)
    dark=(rgb.max(axis=2)<100)&solid&(xx>95)&(xx<385)&(yy>65)&(yy<235)
    seen=np.zeros_like(dark);components=[]
    for sy,sx in np.argwhere(dark):
        if seen[sy,sx]:continue
        seen[sy,sx]=True;queue=deque([(sy,sx)]);xs=[];ys=[]
        while queue:
            y,x=queue.popleft();xs.append(x);ys.append(y)
            for dy,dx in [(-1,0),(1,0),(0,-1),(0,1)]:
                ny,nx=y+dy,x+dx
                if 0<=ny<360 and 0<=nx<480 and dark[ny,nx] and not seen[ny,nx]:
                    seen[ny,nx]=True;queue.append((ny,nx))
        rect=[int(min(xs)),int(min(ys)),int(max(xs)+1),int(max(ys)+1)]
        w,h=rect[2]-rect[0],rect[3]-rect[1]
        if len(xs)>70 and h/w>.8:components.append((len(xs),rect))
    selected=sorted(components,reverse=True)[:2]
    assert len(selected)==2,(frame,components)
    return sorted([r for _,r in selected],key=lambda r:r[0])


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    config=json.loads((SOURCE_DIR/'source-config.json').read_text())
    contours={};metadata={}
    for frame,entry in config.items():
        image=Image.open(SOURCE_DIR/entry['file'])
        if 'crop' in entry:image=image.crop(entry['crop'])
        rgba=np.asarray(image.convert('RGBA'));rgb=rgba[:,:,:3].astype(np.float32)
        if entry.get('mask')=='alpha':
            mask=rgba[:,:,3]>230
        else:
            mask=(rgb[:,:,2]-rgb[:,:,0]>35)&(rgb[:,:,1]-rgb[:,:,0]>24)&(rgb[:,:,1]>85)
            if entry.get('drop_ground_shadow'):
                # Presentation-board contact shadows are cooler/less saturated
                # than the blue torso; do not turn them into a second base lip.
                lower=np.indices(mask.shape)[0]>mask.shape[0]*.72
                mask[lower] &= (rgb[:,:,1]-rgb[:,:,0]>42)[lower]
        solid=main_component(mask)
        yy,xx=np.where(solid);bbox=(int(xx.min()),int(yy.min()),int(xx.max()+1),int(yy.max()+1))
        # All six frames share one canvas, visible extent and foot baseline.
        # This compensates for generation framing, not for runtime mood changes.
        registered=Image.new('RGB',SIZE)
        resized=image.convert('RGB').crop(bbox).resize((420,300),Image.Resampling.LANCZOS)
        registered.paste(resized,(30,40));raw_rgb=np.asarray(registered).copy()
        mask_image=Image.fromarray(solid.astype(np.uint8)*255).crop(bbox)
        norm=Image.new('L',SIZE)
        norm.paste(mask_image.resize((420,300),Image.Resampling.LANCZOS),(30,40))
        norm=norm.filter(ImageFilter.MedianFilter(3))
        coverage=np.asarray(norm,dtype=np.float32)/255
        curve,alpha=outline(coverage)
        inner=np.asarray(norm.filter(ImageFilter.MinFilter(7)),dtype=np.float32)/255
        protected=inner>.99
        weight=gaussian(inner)
        bleed=gaussian(raw_rgb*inner[:,:,None])/np.maximum(weight[:,:,None],1e-6)
        texture=np.clip(np.rint(bleed),0,255).astype(np.uint8)
        texture[protected]=raw_rgb[protected]
        Image.fromarray(texture).save(OUT/f'{frame}-texture.png')
        cutout=np.dstack([texture,alpha]);cutout[alpha==0,:3]=0
        Image.fromarray(cutout).save(OUT/f'{frame}.png')
        assert np.array_equal(texture[protected],raw_rgb[protected])
        curve['eyes']=eye_rects(raw_rgb,coverage>.5,frame)
        # Foreground landmarks guard against accidentally clipping a raised tip.
        candidates=protected.copy();y,x=np.indices(candidates.shape)
        candidates &= (x>360)&(y>100)&(y<285)
        cy,cx=np.where(candidates)
        curve['protectedPoints']=[]
        if len(cx):
            index=np.argmax(cx)
            curve['protectedPoints']=[[float(cx[index])+.5,float(cy[index])+.5]]
        contours[frame]=curve
        metadata[frame]={'source':entry['file'],'source_crop':entry.get('crop'),
          'foreground_bbox':bbox,'canvas':SIZE,'registered_extent':[30,40,450,340],
          'eyes':curve['eyes'],'protected_inner_rgb_unchanged':True,
          'render':'native-cubic-outline / opaque-bleed / natural-arm source'}
        print(frame,'source',bbox,'eyes',curve['eyes'])
    (OUT/'contours.json').write_text(json.dumps(contours,separators=(',',':'))+'\n')
    (OUT/'source-map.json').write_text(json.dumps(metadata,indent=2)+'\n')


if __name__=='__main__':main()
