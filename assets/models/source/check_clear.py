"""Clearances measured on the saved files: wheel against everything else, and arms/swords/gun against the shell in every pose."""
import sys; from kit import *; import numpy as np, trimesh, manifold3d as mf
from applications.SPADRA.modeller import geom as G, xform as X
def load(p):
    S,_=IO.open_file(p); d=S.model.d; out=[]
    for b,r in S.state.bodies.items():
        t=G.triangulate(r.mesh); o=d['bodies'][b]['object']; M=np.array(X.world(d['objects'],o)); v=np.array(t['vertices'])@M[:3,:3].T+M[:3,3]
        ch=[];q=o
        while q: ch.append(d['objects'][q]['name']); q=d['objects'][q]['parent']
        out.append((ch,d['bodies'][b]['name'],v,np.array(t['triangles'])))
    return out
MV=('arm_','sword_','gun')
for u,R in (('minion',.28*1.3),('main',.40*1.3)):
    for ps in ('stowed','gun','sword','swing'):
        P=load('out/%s_red_%s.sgeo'%(u,ps)); ctr=np.array([[0,0,R]]); best=(9,)
        for c,n,v,f in P:
            if 'wheel' in c: continue
            _,d,_=trimesh.proximity.closest_point(trimesh.Trimesh(v,f,process=False),ctr)
            if d[0]-R<best[0]: best=(d[0]-R,c[0],n)
        S=[(c,n,v.min(0),v.max(0),mf.Manifold(mf.Mesh64(v,f.astype(np.uint64)))) for c,n,v,f in P if 'wheel' not in c]
        mv=[x for x in S if any(y.startswith(MV) for y in x[0])]; sh=[x for x in S if not any(y.startswith(MV) for y in x[0])]; hits={}
        fam=lambda c:next(y for y in c if y.startswith(MV))
        for i,a in enumerate(mv):
            for b in sh+[z for z in mv[i+1:] if fam(z[0])[-1]!=fam(a[0])[-1] or fam(z[0])[:3]!=fam(a[0])[:3]]:
                if (a[2]>b[3]).any() or (b[2]>a[3]).any(): continue
                V=(a[4]^b[4]).volume()*1e6
                if V>.02: hits[a[0][0]+'/'+a[1]+' x '+b[0][0]+'/'+b[1]]=round(V,2)
        lo=np.min([v.min(0) for _,_,v,_ in P],0); hi=np.max([v.max(0) for _,_,v,_ in P],0)
        print(u,ps,'| wheel gap %.1f mm (%s %s)'%(best[0]*1000,*best[1:]),'| W%.3f L%.3f H%.3f  y %.3f..%.3f'%(*(hi-lo),lo[1],hi[1]),'| overlap cm3',hits)

        # attached: every body must reach the shell through neighbours closer than a panel gap; mirrored: left/right body lists must match
        if ps=='gun':
            tol=.0045*R/.28; A=[x for x in S if x[0][0]!='shield']; seen={next(i for i,x in enumerate(A) if x[1]=='roof')}; todo=list(seen)
            while todo:
                i=todo.pop()
                for j,x in enumerate(A):
                    if j not in seen and (A[i][2]<=x[3]+tol).all() and (x[2]<=A[i][3]+tol).all() and A[i][4].min_gap(x[4],tol*2)<=tol: seen.add(j); todo.append(j)
            print('   not attached:',[x[0][0]+'/'+x[1] for j,x in enumerate(A) if j not in seen])
            key=lambda lo,hi:tuple(np.round([lo[0],hi[0],lo[1],hi[1],lo[2],hi[2]],3)+0.)
            K1={key(x[2],x[3]) for x in S}; near=lambda q:any(np.abs(np.array(q)-np.array(z)).max()<.0025 for z in K1)
            print('   no mirror partner:',[x[0][0]+'/'+x[1] for x in S if not near(key(np.array([-x[3][0],*x[2][1:]]),np.array([-x[2][0],*x[3][1:]])))])
