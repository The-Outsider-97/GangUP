import math
from kit import *
R=.28; C=(0,0,R)          # wheel radius and centre of the minion, in metres; the Main uses the same frame scaled by k

SCALE=1.3                 # units enlarged 30% against the props (user, 24 Dec 2026)
def sword(K,name,parent,pos,main=False):
    o=K.obj(name,parent,pos); w=.034 if main else .027; L=.27 if main else .24
    K.prism(o,[(-w,-.055),(w,-.055),(w*.95,-L),(0,-L-.045),(-w*.95,-L)],'dark_metal','x',-.007,.007,.003,name='blade')
    K.prism(o,[(-.006,-.06),(.006,-.06),(.006,-L),(0,-L-.02),(-.006,-L)],'glow_cyan','x',-.0095,.0095,name='blade_core')
    K.prism(o,[(-.05,-.03),(.05,-.03),(.044,-.056),(.012,-.066),(-.012,-.066),(-.044,-.056)],'gold_trim','x',-.012,.012,.003,name='guard')
    K.box(o,(0,0,.005),(.018,.022,.066),'dark_metal',.003,'grip'); K.box(o,(0,0,.044),(.020,.022,.012),'gold_trim',.003,'pommel')
    if main: K.prism(o,[(-.062,-.02),(-.0505,-.02),(-.0505,-.05),(-.062,-.09)],'gold_trim','x',-.008,.008,.002,name='guard_horn'); K.prism(o,[(.062,-.02),(.062,-.09),(.0505,-.05),(.0505,-.02)],'gold_trim','x',-.008,.008,.002,name='guard_horn')
    return o

def shield(K,parent,main):
    o=K.obj('shield',parent,(0,.402,.3625 if main else .40)); a,h=(.31,.19); n=10; m=6; sec=[]
    if main:h=.222
    outer=[];inner=[]
    def P(i,j,t):
        u=-1+2*i/n; q=-1+2*j/m; bul=.055*(1-u*u)*(1-.35*q*q)+.012*(1-q*q); return (u*a, bul+t, q*h*(1-.06*u*u))
    v=[P(i,j,t) for t in (0,.006) for j in range(m+1) for i in range(n+1)]; N=(n+1)*(m+1); f=[]
    I=lambda i,j,t:t*N+j*(n+1)+i
    for j in range(m):
        for i in range(n):
            f.append([I(i,j,1),I(i,j+1,1),I(i+1,j+1,1),I(i+1,j,1)][::-1][::-1]); f.append([I(i,j,0),I(i+1,j,0),I(i+1,j+1,0),I(i,j+1,0)])
    ring=[(i,0) for i in range(n)]+[(n,j) for j in range(m)]+[(i,m) for i in range(n,0,-1)]+[(0,j) for j in range(m,0,-1)]
    for q in range(len(ring)):
        x,y=ring[q],ring[(q+1)%len(ring)]; f.append([I(*x,0),I(*x,1),I(*y,1),I(*y,0)])
    K.mesh(o,v,f,'shield','energy_field'); return o

def unit(name,main=False,team='#A81418'):
    K=Kit(name,team); K.k=SCALE*(.40/.28 if main else 1.0)
    root=K.obj(name); body=K.obj('body',root)
    w=K.obj('wheel',root,C); v,f=tread_sphere((0,0,0),R,6 if main else 5); K.mesh(w,v,f,'rubber','tread_ball')
    ch=lambda i,p:K.obj('chunk_%02d_%s'%(i,p),body)
    # ---- roof / hood: three chunks meeting on panel lines. z .600 to .705, wheel top is .560
    nose=-.40 if main else -.345
    prof=[(-.10,.602),(-.10,.706),(nose,.668),(nose,.628),(nose+.05,.608)]
    for i,s,n in ((1,-1,'hood_R'),(2,1,'hood_L')):
        o=ch(i,n)
        if main: # chevron prow: the centre line reaches further forward than the corners
            K.prism(o,[(s*.0015,-.10),(s*.0015,-.42),(s*.12,-.40),(s*.372,-.28),(s*.372,-.10)],'team','z',.602,.690,.008,name='hood')
            K.prism(o,[(s*.03,-.105),(s*.03,-.33),(s*.13,-.315),(s*.33,-.225),(s*.33,-.105)],'team','z',.692,.724,.008,name='hood_layer')
            K.prism(o,[(s*.13,-.4005),(s*.365,-.290),(s*.365,-.273),(s*.13,-.382)],'gold_trim','z',.594,.606,name='prow_trim')
            K.prism(o,[(s*.17,-.392),(s*.31,-.327),(s*.31,-.30),(s*.17,-.365)],'glow_white','z',.632,.658,name='headlight')
        else:
            K.prism(o,prof,'team','x',s*.0015,s*.35,.007,name='hood')
            K.box(o,(s*.225,nose-.001,.648),(.105,.012,.024),'glow_white',.003,'headlight'); K.box(o,(s*.225,nose+.004,.648),(.125,.014,.036),'dark_metal',.003,'headlight_frame')
        K.prism(o,[(-.28,.585),(-.10,.585),(-.10,.600),(-.28,.600)],'dark_metal','x',s*.02,s*.29,name='underside')
    o=ch(3,'roof')
    X=.372 if main else .35
    K.prism(o,[(-.097,.602),(-.097,.706),(.13,.706),(.235,.602)],'team','x',-X,X,.007,name='roof')
    for s in (-1,1):
        K.box(o,(s*.20,.245,.600),(.115,.05,.045),'dark_metal',.006,'taillight_frame'); K.box(o,(s*.20,.272,.600),(.085,.012,.022),'glow_red',.002,'taillight')
    K.box(o,(0,.235,.592),(.24,.04,.03),'dark_metal',.004,'vent')
    zg=.732 if main else .724; c0=(0,.03)
    K.prism(o,[(c0[0]+.098*math.cos(math.radians(22.5+45*i)),c0[1]+.098*math.sin(math.radians(22.5+45*i))) for i in range(8)],'team','z',.698,zg-.008,.006,name='turret_base')
    K.cyl(o,(*c0,zg-.006),.074,.016,'dark_metal','z',24,.003,'turret_collar')
    for sx in (-1,1):
        for sy in (-1,1): K.box(o,(sx*.066,c0[1]+sy*.066,zg-.008),(.024,.024,.014),'edge_metal',.003,'turret_bolt')
    # ---- pillars (with sword docks), each one chunk
    pil=[(-.055,.075),(.092,.075),(.100,.26),(.100,.598),(-.265,.598),(-.225,.560),(-.075,.485),(-.070,.27)]
    e=.0125 if main else 0; dock=[(-.012-e,.140),(.052+e,.140),(.075+e,.19),(.075+e,.540),(-.035-e,.540),(-.035-e,.19)]
    for i,s,n in ((4,-1,'pillar_R'),(5,1,'pillar_L')):
        o=ch(i,n)
        K.prism(o,pil,'dark_metal','x',s*.314,s*.332,name='pillar_core'); K.prism(o,pil,'team','x',s*.3325,s*.352,.004,holes=[dock],name='pillar_armour')
        K.box(o,(s*.305,.02,.28),(.016,.05,.05),'edge_metal',.004,'roller_mount')
        # yoke that carries the shoulder joint, and a hinge block that carries the side panel
        K.box(o,(s*.307,.092,.365),(.022,.014,.074),'dark_metal',.003,'yoke_root'); K.box(o,(s*.2995,.121,.365),(.007,.060,.074),'dark_metal',.002,'yoke_back')
        for q in (-1,1): K.box(o,(s*.321,.135,.365+q*.034),(.046,.034,.007),'dark_metal',.002,'yoke_plate')
        K.cyl(o,(s*.332,.135,.365),.007,.080,'edge_metal','z',10,name='shoulder_pin')
        K.box(o,(s*.309,.104,.535),(.018,.040,.070),'dark_metal',.003,'panel_hinge')
        if main: # layered shoulder armour
            K.prism(o,[(-.20,.553),(-.24,.61),(-.18,.672),(.16,.672),(.215,.60),(.17,.553)],'team','x',s*.3745,s*.396,.008,name='pauldron'); K.prism(o,[(-.15,.572),(-.18,.612),(-.145,.65),(.125,.65),(.165,.60),(.14,.572)],'gold_trim','x',s*.3962,s*.401,.002,name='pauldron_trim')
            K.box(o,(s*.3625,-.01,.578),(.020,.16,.03),'dark_metal',.004,'pauldron_mount'); K.prism(o,[(-.075,.06),(.11,.06),(.12,.14),(-.085,.14)],'team','x',s*.3525,s*.37,.005,name='foot_plate')
    # ---- rear housing and thin side panels that leave a pocket for the folded arms
    o=ch(6,'housing')
    K.prism(o,[(-.235,.30),(.235,.30),(.235,.555),(-.235,.555)],'dark_metal','y',.302,.345,.006,name='housing_core')
    for s in (-1,1): K.prism(o,[(s*.235,.31),(s*.235,.55),(s*.165,.55),(s*.09,.44),(s*.09,.42),(s*.165,.31)],'team','y',.346,.370,.006,name='housing_armour')
    K.box(o,(0,.355,.43),(.20,.018,.03),'team',.004,'housing_bar'); K.box(o,(0,.351,.495),(.15,.012,.05),'dark_metal',.004,'grille'); K.box(o,(0,.351,.36),(.15,.012,.05),'dark_metal',.004,'grille')
    em=[(-1,.225),(1,.225),(-1,.578),(1,.578)] if not main else [(-1,.165),(1,.165),(-1,.365),(1,.365),(-1,.560),(1,.560)]
    for s,z in em:
        K.box(o,(s*.262,.372,z),(.075,.058,.042),'dark_metal',.008,'emitter'); K.box(o,(s*.262,.4045,z),(.05,.008,.014),'glow_cyan',.002,'emitter_core'); 
        lo,hi=(z-.021,max(z+.021,.33)) if z<.4 else (min(z-.021,.53),z+.021)
        K.box(o,(s*.2255,.330,(lo+hi)/2),(.03,.05,hi-lo),'dark_metal',.004,'emitter_arm')
    for i,s,n in ((7,-1,'side_R'),(8,1,'side_L')):
        o=ch(i,n); q=[(.103,.415),(.103,.585),(.235,.585),(.29,.555),(.372,.555),(.372,.33),(.32,.30),(.175,.29),(.175,.415)]
        K.prism(o,q,'team','x',s*.2975,s*.3125,.003,name='side_panel'); K.box(o,(s*.266,.325,.43),(.072,.036,.16),'dark_metal',.004,'panel_mount')
    # ---- sensor
    o=K.obj('sensor',body,(0,(-.36 if main else -.325),.70))
    if main:
        K.prism(o,[(-.13,-.012),(.13,-.012),(.15,.02),(.10,.052),(-.10,.052),(-.15,.02)],'dark_metal','y',-.045,.05,.006,name='sensor_bar')
        for x,r in ((0,.024),(-.075,.016),(.075,.016)): K.cyl(o,(x,-.05,.02),r+.007,.02,'edge_metal','y',14,name='lens_ring'); K.cyl(o,(x,-.0605,.02),r,.006,'glow_cyan','y',14,name='lens')
    else:
        K.prism(o,[(-.075,-.015),(.075,-.015),(.085,.01),(.05,.036),(-.05,.036),(-.085,.01)],'dark_metal','y',-.04,.045,.005,name='sensor_body')
        K.cyl(o,(0,-.046,.010),.023,.02,'edge_metal','y',14,name='lens_ring'); K.cyl(o,(0,-.0565,.010),.016,.006,'glow_cyan','y',14,name='lens')
        for x in (-.05,.05): K.box(o,(x,-.042,.010),(.018,.01,.024),'glow_cyan',.002,'lens_side')
        K.box(o,(0,.010,-.022),(.11,.06,.026),'dark_metal',.004,'sensor_mount')
    # ---- roof gun: yaw on the ring, pitch on the cradle, muzzle is an empty point
    g=K.obj('gun',body,(0,.03,zg)); K.cyl(g,(0,0,.008),.062,.016,'edge_metal','z',20,.003,'yaw_ring')
    for s in (-1,1): K.box(g,(s*.036,0,.042),(.014,.04,.060),'dark_metal',.004,'yoke')
    p=K.obj('gun_pitch',g,(0,0,.060 if main else .052)); 
    if main:
        K.prism(p,[(-.10,-.020),(.075,-.020),(.075,.026),(-.06,.030),(-.10,.012)],'team','x',-.027,.027,.005,name='receiver')
        for x in (-.0135,.0135): K.cyl(p,(x,-.26,.0),.0105,.33,'dark_metal','y',12,name='barrel'); K.cyl(p,(x,-.435,.0),.0128,.05,'edge_metal','y',12,name='muzzle_brake',r_in=.007)
        K.box(p,(0,-.20,0),(.05,.05,.03),'gold_trim',.004,'barrel_clamp'); K.box(p,(0,.045,.024),(.022,.05,.012),'glow_cyan',.003,'power_cell'); K.obj('muzzle',p,(0,-.462,0)); K.cyl(p,(0,0,0),.010,.092,'edge_metal','x',12,.002,'trunnion')
    else:
        K.prism(p,[(-.08,-.018),(.065,-.018),(.065,.020),(-.05,.024),(-.08,.010)],'dark_metal','x',-.026,.026,.004,name='receiver')
        K.cyl(p,(0,-.20,0),.011,.25,'dark_metal','y',12,name='barrel'); K.cyl(p,(0,-.345,0),.0165,.05,'edge_metal','y',12,name='muzzle_brake',r_in=.008); K.box(p,(0,.02,.021),(.02,.05,.012),'glow_cyan',.002,'power_cell'); K.obj('muzzle',p,(0,-.372,0)); K.cyl(p,(0,0,0),.010,.092,'edge_metal','x',12,.002,'trunnion')
    # ---- folding arms: shoulder (2 axes), elbow (1 axis), hand; pivots on the joints
    for s,n in ((-1,'R'),(1,'L')):
        a=K.obj('arm_'+n,body,(s*.332,.135,.365)); K.cyl(a,(0,0,0),.024,.034,'edge_metal','x',14,.003,'shoulder'); K.prism(a,[(.0,-.014),(.20,-.011),(.20,.011),(.0,.014)],'dark_metal','x',-.009,.009,.003,name='upper_arm')
        fo=K.obj('forearm_'+n,a,(0,.20,0)); K.cyl(fo,(0,0,0),.019,.032,'edge_metal','x',14,.003,'elbow'); K.prism(fo,[(.012,-.013),(.15,-.010),(.15,.010),(.012,.013)],'team' if main else 'dark_metal','x',-.011,.011,.003,name='forearm')
        h=K.obj('hand_'+n,fo,(0,.155,0)); K.box(h,(0,.006,0),(.026,.022,.026),'edge_metal',.004,'wrist')
        for q in (-1,1): K.box(h,(q*.0155,.047,0),(.006,.066,.020),'dark_metal',.002,'finger')
    for s,n in ((-1,'R'),(1,'L')): sword(K,'sword_'+n,root,(s*.3455,.02,.478),main)
    shield(K,root,main)
    # ---- the Main's own silhouette: crest, command antenna
    if main:
        o=K.obj('crest',body,(0,.12,.706))
        for s in (-1,1):
            K.prism(o,[(-.02,-.004),(.11,-.10),(.20,.09),(.165,.115),(.06,.045)],'team','x',s*.20,s*.222,.005,name='crest_fin'); K.prism(o,[(.055,.047),(.163,.119),(.198,.094),(.21,.105),(.165,.135),(.05,.062)],'gold_trim','x',s*.198,s*.224,.002,name='crest_edge')
        for sx,n in ((-1,'R'),(1,'L')):
            o=K.obj('antenna_'+n,body,(sx*.29,.09,.706)); K.cyl(o,(0,0,.010),.018,.028,'edge_metal','z',12,.003,'antenna_base'); K.cyl(o,(0,0,.12),.005,.20,'dark_metal','z',8,name='mast'); K.box(o,(0,0,.225),(.014,.014,.022),'glow_cyan',.003,'beacon')
            K.box(o,(0,.022,.17),(.006,.05,.006),'dark_metal',0,'crossbar')
    return K

STOW_ARM=lambda s:{'rot':(4,0,0),'el':(158,0,0)}
def poses(main):
    P={}
    arm={}
    for s,n in ((-1,'R'),(1,'L')): arm['arm_'+n]=(None,(4,0,0)); arm['forearm_'+n]=(None,(158,0,0))
    P['stowed']={**arm,'gun':(None,(0,0,180)),'gun_pitch':(None,(17,0,0))}
    P['gun']={**arm,'gun':(None,(0,0,0)),'gun_pitch':(None,(0,0,0))}
    # sword arm: shoulder turns out and rolls so that the elbow hinge stands upright; forearm comes forward
    def held(s,n,yaw,elbow):
        import numpy as np
        from applications.SPADRA.modeller import xform as X
        M=lambda p,r:np.array(X.from_trs(p,r,(1,1,1)))
        ar=(0,s*90,-s*yaw); fr=(elbow,0,0)
        W=M((s*.332,.135,.365),ar)@M((0,.20,0),fr)@M((0,.155+.071,0),(0,0,0))
        d=W[:3,1]; ang=math.degrees(math.atan2(d[0],-d[1]))     # heading of the forearm, 0 = straight ahead
        return {'arm_'+n:(None,ar),'forearm_'+n:(None,fr),'sword_'+n:(tuple(W[:3,3]),(-90,0,ang))}
    P['sword']={**P['stowed'],**held(-1,'R',95,68),**held(1,'L',80,78)}
    P['swing']={**P['stowed'],**held(-1,'R',70,118),**held(1,'L',105,40)}
    return P
