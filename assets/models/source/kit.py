"""Thin helpers over Modeller's public Session.run operations. Units: metres, +Z up, units face -Y (Modeller's game-export convention)."""
import math, os, sys
ROOT=os.environ.get('SLAI_ROOT','/home/claude/work/SLAI'); sys.path.insert(0,ROOT)
from applications.SPADRA.modeller.model import Model
from applications.SPADRA.modeller.session import Session
from applications.SPADRA.modeller import sgeo_io as IO, gameexport as GX

MATS={'team':('#A81418',None,1),'dark_metal':('#2B2D31',None,1),'edge_metal':('#74777C',None,1),'rubber':('#26272A',None,1),
 'gold_trim':('#A07A3A',None,1),'glow_cyan':('#0FA8D8','#0FA8D8',1),'glow_white':('#BDEFFF','#9CDCF2',1),'glow_red':('#F03010','#E82A08',1),
 'shield':('#12A9E0','#0A6C98',.42),'container':('#D9921A',None,1),'container_dark':('#8E5C10',None,1),'wood':('#6B4527',None,1),'wood_dark':('#4A2F1B',None,1),
 'stencil':('#17130F',None,1),'floor':('#4B4F54',None,1),'floor_line':('#B9A24A',None,1),'wall':('#5B6167',None,1),'zone_green':('#1F7A45',None,1),'zone_red':('#8A2323',None,1),'lamp':('#FFF1CF','#FFE7B0',1)}

class Kit:
    def __init__(s,name,team='#A81418'):
        s.S=Session(Model(name,'m')); s.k=1.0; s.used=set(); s.team=team; s.names={}
    def run(s,op,**a): return s.S.run(op,a)['result']
    def mat(s,n):
        if n not in s.used:
            c,e,o=MATS[n]; c=s.team if n=='team' else c
            a=dict(name=n,colour=c); 
            if e:a['emissive']=e
            if o!=1:a['opacity']=o
            s.run('define_material',**a); s.used.add(n)
        return n
    def obj(s,name,parent=None,pos=(0,0,0),rot=(0,0,0)):
        o=s.run('new_object',name=name,parent=parent,position=[c*s.k for c in pos],rotation=list(rot))['object']; s.names[name]=o; return o
    def _fin(s,b,m,bev,seg=1):
        s.run('set_body',body=b,material=s.mat(m))
        if bev: s.run('add_modifier',body=b,kind='chamfer' if seg==1 else 'bevel',args={'width':bev*s.k,'angle':25} if seg==1 else {'width':bev*s.k,'segments':seg,'angle':25})
        return b
    def prism(s,o,pts,m,axis='x',a=0.,b=.1,bev=0.,holes=(),name='panel'):
        """Extrude a 2D outline. axis x: points are (y,z); y: (x,z); z: (x,y). From a to b along the axis."""
        a,b=min(a,b),max(a,b); k=s.k
        org,u,v={'x':((a,0,0),(0,1,0),(0,0,1)),'y':((0,b,0),(1,0,0),(0,0,1)),'z':((0,0,a),(1,0,0),(0,1,0))}[axis]
        if bev and not holes: return s._loft(o,pts,org,u,v,b-a,bev,m,name)
        pr={'plane':{'origin':[c*k for c in org],'u':list(u),'v':list(v)},'outer':[[p[0]*k,p[1]*k] for p in pts]}
        if holes: pr['holes']=[[[p[0]*k,p[1]*k] for p in h] for h in holes]
        r=s.run('create_profile_body',object=o,profile=pr,extrude=(b-a)*k,body_name=name)
        return s._fin(r['body'],m,0 if holes else bev)
    def _loft(s,o,pts,org,u,v,depth,bev,m,name):
        """Chamfered panel of any outline (concave too) as a four-ring Modeller loft: Modeller's own bevel refuses concave corners."""
        k=s.k; w=(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]); bev=min(bev,depth*.35)
        if sum(p[0]*q[1]-q[0]*p[1] for p,q in zip(pts,pts[1:]+pts[:1]))<0: pts=pts[::-1]
        P=cut_corners([tuple(p) for p in pts],bev); I=inset(P,bev)
        at=lambda ring,h:[[ (org[i]+u[i]*x+v[i]*y+w[i]*h)*k for i in range(3)] for x,y in ring]
        r=s.run('create_loft',object=o,sections=[at(I,0),at(P,bev),at(P,depth-bev),at(I,depth)],body_name=name); return s._fin(r['body'],m,0)
    def box(s,o,c,size,m,bev=0.,name='block'):
        x,y,z=c; w,d,h=size
        return s.prism(o,[(x-w/2,y-d/2),(x+w/2,y-d/2),(x+w/2,y+d/2),(x-w/2,y+d/2)],m,'z',z-h/2,z+h/2,bev,name=name)
    def cyl(s,o,c,r,h,m,axis='z',n=16,bev=0.,name='cylinder',r_in=0):
        i={'x':(1,2,0),'y':(0,2,1),'z':(0,1,2)}[axis]; p=(c[i[0]],c[i[1]]); q=c[i[2]]
        ring=lambda R:[(p[0]+R*math.cos(2*math.pi*j/n),p[1]+R*math.sin(2*math.pi*j/n)) for j in range(n)]
        return s.prism(o,ring(r),m,axis,q-h/2,q+h/2,bev,holes=[ring(r_in)] if r_in else (),name=name)
    def mesh(s,o,v,f,m,name='mesh'):
        r=s.run('create_mesh',object=o,vertices=[[c*s.k for c in p] for p in v],faces=[list(q) for q in f],body_name=name); return s._fin(r['body'],m,0)
    def link(s,src,name,pos,rot=(0,0,0),parent=None):
        o=s.run('link_object',object=src,name=name)
        for a,b in o['bodies'].items(): s.run('set_body',body=b,material=s.S.model.d['bodies'][a]['material'])
        s.run('set_object',object=o['object'],parent=parent); s.run('set_transform',object=o['object'],position=list(pos),rotation=list(rot)); return o['object']
    def pose(s,p):
        for n,(pos,rot) in p.items():
            a=dict(object=s.names[n]); 
            if pos is not None:a['position']=[c*s.k for c in pos]
            if rot is not None:a['rotation']=list(rot)
            s.run('set_transform',**a)
    def tris(s):
        from applications.SPADRA.modeller import geom as G
        return sum(len(G.triangulate(r.mesh)['triangles']) for r in s.S.state.bodies.values())
    def bad(s): return [(s.S.model.d['bodies'][b]['name'],r['class'],r.get('self_intersections')) for b,r in s.S.state.reports.items() if r['class']!='closed_solid' or not r['ok']]
    def save(s,path):
        if os.path.exists(path): os.remove(path)
        IO.save(s.S,path); S2,rep=IO.open_file(path); same=S2.model.digest()==s.S.model.digest()
        from src.utils.sgeo import SGEODocument
        v=SGEODocument.open(path).validate(); err=[i for i in v.issues if i.severity=='error']
        glb,info=GX.export_glb(S2); open(path[:-5]+'.glb','wb').write(glb)
        print('%-26s %7d tris  %4d bodies  %6d KB  reopen_same=%s validator_errors=%d  not_closed=%s'%(os.path.basename(path),info['triangles'],len(s.S.state.bodies),os.path.getsize(path)//1024,same,len(err),s.bad()[:4]))
        return info

def cut_corners(P,c):
    """Chamfer convex corners that turn more than 40 degrees, by at most a quarter of the shorter neighbouring side."""
    out=[];n=len(P)
    for i in range(n):
        a,b,d=P[i-1],P[i],P[(i+1)%n]; e=(a[0]-b[0],a[1]-b[1]); f=(d[0]-b[0],d[1]-b[1]); le,lf=math.hypot(*e),math.hypot(*f)
        cr=(b[0]-a[0])*(d[1]-b[1])-(b[1]-a[1])*(d[0]-b[0]); turn=math.degrees(math.atan2(cr,-(e[0]*f[0]+e[1]*f[1]))); t=min(c*max(1,1.35*math.tan(math.radians(abs(turn))/4)/max(.05,math.cos(math.radians(turn)/2))),le*.25,lf*.25)
        out+= [(b[0]+e[0]/le*t,b[1]+e[1]/le*t),(b[0]+f[0]/lf*t,b[1]+f[1]/lf*t)] if turn>40 else [b]
    return out
def inset(P,d):
    out=[];n=len(P); T=[]
    for i in range(n):
        a,b,c=P[i-1],P[i],P[(i+1)%n]; e=(b[0]-a[0],b[1]-a[1]); f=(c[0]-b[0],c[1]-b[1]); T.append(math.tan(math.atan2(e[0]*f[1]-e[1]*f[0],e[0]*f[0]+e[1]*f[1])/2))
    for i in range(n):      # an edge must keep at least a fifth of its length
        g=T[i]+T[(i+1)%n]
        if g>0: d=min(d,.8*math.dist(P[i],P[(i+1)%n])/g)
    for i in range(n):
        a,b,c=P[i-1],P[i],P[(i+1)%n]; l1,l2=math.dist(a,b),math.dist(b,c)
        n1=(-(b[1]-a[1])/l1,(b[0]-a[0])/l1); n2=(-(c[1]-b[1])/l2,(c[0]-b[0])/l2); q=1+n1[0]*n2[0]+n1[1]*n2[1]
        out.append((b[0]+d*(n1[0]+n2[0])/max(q,.2),b[1]+d*(n1[1]+n2[1])/max(q,.2)))
    return out

def geodesic(freq):
    t=(1+5**.5)/2; V=[(-1,t,0),(1,t,0),(-1,-t,0),(1,-t,0),(0,-1,t),(0,1,t),(0,-1,-t),(0,1,-t),(t,0,-1),(t,0,1),(-t,0,-1),(-t,0,1)]
    F=[(0,11,5),(0,5,1),(0,1,7),(0,7,10),(0,10,11),(1,5,9),(5,11,4),(11,10,2),(10,7,6),(7,1,8),(3,9,4),(3,4,2),(3,2,6),(3,6,8),(3,8,9),(4,9,5),(2,4,11),(6,2,10),(8,6,7),(9,8,1)]
    out=[];idx={};nf=[]
    def pt(p):
        l=math.sqrt(sum(c*c for c in p)); p=tuple(c/l for c in p); key=tuple(round(c,6) for c in p)
        if key not in idx: idx[key]=len(out); out.append(p)
        return idx[key]
    for a,b,c in F:
        g={}
        for i in range(freq+1):
            for j in range(freq+1-i):
                k=freq-i-j; g[i,j]=pt([(V[a][q]*k+V[b][q]*i+V[c][q]*j)/freq for q in range(3)])
        for i in range(freq):
            for j in range(freq-i):
                nf.append((g[i,j],g[i+1,j],g[i,j+1]))
                if i+j<freq-1: nf.append((g[i+1,j],g[i+1,j+1],g[i,j+1]))
    return out,nf

def tread_sphere(c,R,freq=5,groove=.006,w=.16):
    """One closed skin: every geodesic triangle is a raised rubber tile, the lines between them are grooves."""
    P,F=geodesic(freq); v=[tuple(c[i]+p[i]*(R-groove) for i in range(3)) for p in P]; f=[]
    for t in F:
        m=[sum(P[q][i] for q in t)/3 for i in range(3)]; n=[]
        for q in t:
            d=[P[q][i]*(1-w)+m[i]*w for i in range(3)]; l=math.sqrt(sum(x*x for x in d)); n.append(len(v)); v.append(tuple(c[i]+d[i]/l*R for i in range(3)))
        f.append(n)
        for i in range(3): j=(i+1)%3; f.append([t[i],t[j],n[j],n[i]])
    return v,f

def merged(K,snap=1e-5):
    """Evaluated geometry of a kit as one clean, unioned solid per material: hidden inner faces disappear. {material: (vertices, faces)}"""
    import numpy as np, manifold3d as mf
    from applications.SPADRA.modeller import geom as G, xform as X
    d=K.S.model.d; by={}
    for b,r in K.S.state.bodies.items():
        t=G.triangulate(r.mesh); M=np.array(X.world(d['objects'],d['bodies'][b]['object'])); v=np.array(t['vertices'])@M[:3,:3].T+M[:3,3]
        by.setdefault(d['bodies'][b]['material'],[]).append(mf.Manifold(mf.Mesh64(v,np.array(t['triangles'],dtype=np.uint64))))
    out={}
    for m,L in by.items():
        u=mf.Manifold.batch_boolean(L,mf.OpType.Add).simplify(snap); q=u.to_mesh64(); v=np.array(q.vert_properties)[:,:3]; f=np.array(q.tri_verts).astype(int)
        out[m]=(v.tolist(),f.tolist())
    return out
