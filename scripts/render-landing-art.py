import math
from pathlib import Path
import numpy as np
from PIL import Image

# Render the original folded ribbon used on the Hack Code landing page.
W, H = 1400, 1100
N, M = 620, 36
t = np.linspace(0, 2 * np.pi, N + 1)
def curve(t):
    return np.stack(((2.05 + .74*np.cos(3*t))*np.cos(2*t),
                     (2.05 + .74*np.cos(3*t))*np.sin(2*t),
                     .92*np.sin(3*t)), axis=-1)
center = curve(t)
tangent = curve(t + .0001) - curve(t - .0001)
tangent /= np.linalg.norm(tangent, axis=1)[:, None]
radial = np.stack((np.cos(2*t), np.sin(2*t), np.zeros_like(t)), axis=-1)
normal = radial - (radial*tangent).sum(axis=1)[:,None]*tangent
normal /= np.linalg.norm(normal, axis=1)[:,None]
side = np.cross(tangent, normal)
angle = .65*np.sin(3*t + .6) + .27
widthdir = normal*np.cos(angle)[:,None] + side*np.sin(angle)[:,None]
face = np.cross(tangent, widthdir)
u = np.linspace(-1, 1, M+1)
# Slightly cupped cross-section with fine rolled edges.
points = center[:,None,:] + widthdir[:,None,:]*(.49*u[None,:,None]) + face[:,None,:]*(.105*(1-u[None,:,None]**2) + .018*np.exp(-((np.abs(u[None,:,None])-.93)/.07)**2))
# Rotate the sculpture into a three-quarter view.
def rotation(a,b,c):
    rx=np.array([[1,0,0],[0,np.cos(a),-np.sin(a)],[0,np.sin(a),np.cos(a)]])
    ry=np.array([[np.cos(b),0,np.sin(b)],[0,1,0],[-np.sin(b),0,np.cos(b)]])
    rz=np.array([[np.cos(c),-np.sin(c),0],[np.sin(c),np.cos(c),0],[0,0,1]])
    return rz@ry@rx
rot = rotation(.82,-.34,-.46)
points = points @ rot.T
dt=np.gradient(points,axis=0)
du=np.gradient(points,axis=1)
norm=np.cross(dt,du)
norm/=np.maximum(np.linalg.norm(norm,axis=2)[:,:,None],1e-9)
# Two-sided satin lighting, with a warm grazing highlight.
norm=np.where(norm[:,:,2,None]<0,-norm,norm)
light=np.array([-.45,.65,1.1]); light/=np.linalg.norm(light)
rim=np.array([.9,.15,.65]); rim/=np.linalg.norm(rim)
half=light+np.array([0,0,1]); half/=np.linalg.norm(half)
diff=np.maximum(norm@light,0)
spec=np.maximum(norm@half,0)**28
edge=np.maximum(norm@rim,0)**5
phase=(np.sin(3*t[:,None]-.8)+1)/2
base=np.zeros((N+1,M+1,3))
base[:,:,0]=.94
base[:,:,1]=.105+.22*phase
base[:,:,2]=.16-.075*phase
stripe=1-.035*(np.cos(u*math.pi*12)**28)
colors=base*(.28+.72*diff[:,:,None])*stripe[None,:,None]
colors+=spec[:,:,None]*np.array([1,.73,.54])*.9
colors+=edge[:,:,None]*np.array([.7,.12,.18])*.45
colors=np.clip(colors,0,1)
xy=points[:,:,:2].copy()
lo=xy.min(axis=(0,1)); hi=xy.max(axis=(0,1))
scale=min((W-100)/(hi[0]-lo[0]),(H-100)/(hi[1]-lo[1]))
px=(xy[:,:,0]-(lo[0]+hi[0])/2)*scale+W/2
py=-(xy[:,:,1]-(lo[1]+hi[1])/2)*scale+H/2
verts=np.stack([px,py,points[:,:,2]],axis=2)
zbuf=np.full((H,W),-np.inf)
rgba=np.zeros((H,W,4),dtype=np.uint8)
def triangle(a,b,c,ca,cb,cc):
    x0=max(0,int(min(a[0],b[0],c[0]))); x1=min(W-1,int(max(a[0],b[0],c[0]))+1)
    y0=max(0,int(min(a[1],b[1],c[1]))); y1=min(H-1,int(max(a[1],b[1],c[1]))+1)
    if x1<x0 or y1<y0: return
    yy,xx=np.mgrid[y0:y1+1,x0:x1+1]
    xx=xx+.5; yy=yy+.5
    den=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1])
    if abs(den)<1e-8: return
    wa=((b[1]-c[1])*(xx-c[0])+(c[0]-b[0])*(yy-c[1]))/den
    wb=((c[1]-a[1])*(xx-c[0])+(a[0]-c[0])*(yy-c[1]))/den
    wc=1-wa-wb
    z=wa*a[2]+wb*b[2]+wc*c[2]
    old=zbuf[y0:y1+1,x0:x1+1]
    mask=(wa>=0)&(wb>=0)&(wc>=0)&(z>old)
    if not mask.any(): return
    old[mask]=z[mask]
    rgb=wa[:,:,None]*ca+wb[:,:,None]*cb+wc[:,:,None]*cc
    out=rgba[y0:y1+1,x0:x1+1]
    out[mask,:3]=(np.clip(rgb[mask],0,1)**(1/2.2)*255).astype(np.uint8)
    out[mask,3]=255
for i in range(N):
    for j in range(M):
        for tri in (((i,j),(i+1,j),(i+1,j+1)),((i,j),(i+1,j+1),(i,j+1))):
            a,b,c=(verts[k] for k in tri)
            ca,cb,cc=(colors[k] for k in tri)
            triangle(a,b,c,ca,cb,cc)
im=Image.fromarray(rgba,'RGBA')
out=Path(__file__).resolve().parents[1]/'assets'/'landing'
out.mkdir(parents=True,exist_ok=True)
im.save(out/'ribbon.webp',quality=92,method=6)
print(out/'ribbon.webp')
