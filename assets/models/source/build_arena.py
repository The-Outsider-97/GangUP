"""Arena blockout. Cover rectangles are GangUP's own 'crossroads' map (src/engine/arena.ts); game (x right, y down) -> model (x-50, 30-y)."""
from props import *; from units import unit,poses
import json
half=[[16,27,18,33],[22,10,26,14],[22,46,26,50],[30,24,33,36],[38,6,41,16],[38,44,41,54]]; centre=[[44,12,56,21],[44,39,56,48]]
rects=half+[[100-c,b,100-a,d] for a,b,c,d in half]+centre
def tile(r):
    """Split a cover rectangle into container footprints (w,l,cx,cy,rot) that fill it exactly."""
    a,b,c,d=r; w,h=c-a,d-b; X,Y=(a+c)/2-50,30-(b+d)/2
    if (w,h)==(2,6): return [(2,6,X,Y,0)]
    if (w,h)==(4,4): return [(2,4,X-1,Y,0),(2,4,X+1,Y,0)]
    if (w,h)==(3,12): return [(3,6,X,Y-3,0),(3,6,X,Y+3,0)]
    if (w,h)==(3,10): return [(3,6,X,Y+2*(1 if Y>0 else -1),0),(3,4,X,Y-3*(1 if Y>0 else -1),0)]
    if (w,h)==(12,9): return [(3,6,X+dx,Y+dy,90) for dx in (-3,3) for dy in (-3,0,3)]
    raise SystemExit('no tiling for %r'%r)
tiles=[t for r in rects for t in tile(r)]
area=sum(w*l for w,l,*_ in tiles); print('containers',len(tiles),'area',area,'cover area',sum((c-a)*(d-b) for a,b,c,d in rects))
K=Kit('arena_crossroads'); K.S.model.d['bodies']; root=K.obj('arena'); fl=K.obj('floor',root); T=.4
for i in range(10):
    for j in range(6): K.box(fl,(-45+10*i,-25+10*j,-.10),(9.98,9.98,.20),'floor',.0,'slab')
K.box(fl,(0,0,-.26),(104,64,.10),'stencil',0,'subfloor')
w=K.obj('walls',root)
for s in (-1,1):
    K.box(w,(0,s*(30+T/2),1.1),(100+2*T,T,2.6),'wall',.04,'wall'); K.box(w,(s*(50+T/2),0,1.1),(T,60,2.6),'wall',.04,'wall')
    for i in range(-5,6): K.box(w,(i*10*.99,s*(30+T+.10),1.3),(.5,.18,3.0),'dark_metal',.03,'buttress')
    for i in range(-3,4): K.box(w,(s*(50+T+.10),i*9.5,1.3),(.18,.5,3.0),'dark_metal',.03,'buttress')
m=K.obj('markings',root)
for s,z in ((-1,'zone_green'),(1,'zone_red')):   # green spawns left, red right; reinforcement zones x 3..13, y 6..54
    for a,b,c,d in ((3,6,13,6.2),(3,53.8,13,54),(3,6.2,3.2,53.8),(12.8,6.2,13,53.8)): 
        cx=(a+c)/2-50; K.box(m,(cx*-s if s>0 else cx,30-(b+d)/2,.002),(c-a,d-b,.004),z,0,'zone_line')
    K.cyl(m,(s*42,0,.002),1.6,.004,z,'z',40,name='main_spawn',r_in=1.4)
K.cyl(m,(0,0,.002),1.2,.004,'glow_cyan','z',48,name='pickup_ring',r_in=1.1); K.cyl(m,(0,0,.002),2.2,.004,'floor_line','z',48,name='pad_ring',r_in=2.05)
l=K.obj('lights',root)
for x in (-40,-13.3,13.3,40):
    for s in (-1,1): K.cyl(l,(x,s*31.2,4),.12,8,'dark_metal','z',10,name='mast'); K.box(l,(x,s*30.9,7.9),(1.6,.5,.3),'lamp',.04,'lamp')
src={}; pr=K.obj('props',root)
for n,(W,L,x,y,rot) in enumerate(tiles):
    nm='container_%02d_%dx%d'%(n+1,W,L)
    if (W,L) not in src:
        src[W,L]=K.obj(nm,pr); Q=Kit('c'); container(Q,W,L,2.2)
        for mt,(v,f) in merged(Q).items(): K.mesh(src[W,L],v,f,mt,mt)
        K.run('set_transform',object=src[W,L],position=[x,y,0],rotation=[0,0,rot])
    else: K.link(src[W,L],nm,(x,y,0),(0,0,rot),pr)
for n,p in (('spawn_main_green',(-42,0,0)),('spawn_main_red',(42,0,0)),('spawn_crate',(0,0,0))): K.obj(n,root,p)
K.save('out/arena.sgeo'); json.dump({'rects':rects,'tiles':tiles},open('out/layout.json','w'))
