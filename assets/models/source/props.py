from kit import *
def container(K,W,L,H,parent=None,name='container'):
    """Corrugated box container; footprint is exactly W x L so it equals GangUP's cover rectangle."""
    o=K.obj(name,parent); w,l=W/2,L/2; t=.09; d=.045; zb=.16
    n=max(2,round((L-2*t-.1)/.28)); p=(L-2*t)/n; x0,x1=w-.03,w-.03-d
    side=[]
    for i in range(n):
        y=-l+t+i*p; side+=[(x0,y),(x0,y+p*.32),(x1,y+p*.5),(x1,y+p*.82)]
    side.append((x0,l-t))
    ring=side+[(-x,y) for x,y in side[::-1]]
    K.prism(o,ring,'container','z',zb-.02,H-.07,name='corrugated_walls')
    # roof: shallow ribs across
    q=max(3,round((L-2*t)/.42)); r=(L-2*t)/q; top=[(-l+t,H-.10)]
    rib=[]
    for i in range(q): y=-l+t+i*r; rib+=[(y+.001,H-.045),(y+r*.35,H-.045),(y+r*.45,H-.022),(y+r*.9,H-.022)]
    K.prism(o,[(-l+t,H-.085)]+[(l-t,H-.085),(l-t,H-.045)]+rib[::-1],'container','x',-w+.05,w-.05,name='roof')
    for sx in (-1,1):
        K.box(o,(sx*(w-.05),0,H-.06),(.09,L-.22,.10),'container',.008,'top_rail'); K.prism(o,[(-l+.11,.05),(-l+.11,zb+.01),(l-.11,zb+.01),(l-.11,.05)],'container','x',sx*(w-.005),sx*(w-.095),.008,name='bottom_rail')
        for sy in (-1,1):
            K.box(o,(sx*(w-.055),sy*(l-.055),H/2),(.10,.10,H-.30),'container',.008,'corner_post')
            for z in (.075,H-.075): K.box(o,(sx*(w-.08),sy*(l-.08),z),(.16,.16,.15),'container_dark',.012,'corner_casting')
            for z in (.075,H-.075): K.box(o,(sx*(w-.08),sy*(l-.0005),z),(.06,.003,.075),'stencil',0,'casting_hole'); K.box(o,(sx*(w-.0005),sy*(l-.08),z),(.003,.06,.075),'stencil',0,'casting_hole')
        # fork pockets
        for y in (-.45,.45): K.box(o,(sx*(w-.003),y,.105),(.006,.26,.075),'stencil',0,'fork_pocket')
    for sy in (-1,1): K.box(o,(0,sy*(l-.055),H-.06),(W-.33,.09,.10),'container',.008,'header'); K.box(o,(0,sy*(l-.055),.10),(W-.33,.09,.11),'container',.008,'sill')
    # doors at -Y
    dw=(W-.24)/2; dh=H-.32
    for s in (-1,1):
        cx=s*(dw/2+.004); K.box(o,(cx,-l+.045,H/2),(dw-.006,.05,dh),'container',.008,'door')
        for z in (.30,.5,.70): K.box(o,(cx,-l+.0175,.16+dh*z),(dw*.8,.012,dh*.10),'container_dark',.004,'door_pressing')
        for x in (.28,.74):
            X=s*(dw*x); K.cyl(o,(X,-l+.0,H/2),.016,dh+.04,'edge_metal','z',8,name='lock_rod')
            for z in (.05,.95): K.box(o,(X,-l+.006,.16+dh*z),(.07,.022,.05),'edge_metal',.004,'cam_keeper')
        K.box(o,(s*dw*.44,-l-.004,H*.45),(dw*.36,.018,.032),'edge_metal',.004,'handle')
        for z in (.12,.37,.63,.88): K.box(o,(s*(w-.105),-l+.008,.16+dh*z),(.05,.022,.09),'container_dark',.004,'hinge')
    K.prism(o,ring[:1]+[(x0,l-t),(-x0,l-t),(-x0,-l+t)],'container','z',.0,.0,name='x') if 0 else None
    K.box(o,(0,l-.045,H/2),(W-.2,.05,H-.2),'container',.004,'back_wall')
    return o

def crate(K,parent=None,open_=False,taken=False):
    root=K.obj('crate',parent); b=K.obj('base',root); W,D,H=.92,.92,.62; w=W/2
    K.box(b,(0,0,.05),(W-.05,D-.05,.04),'wood_dark',.004,'floor')
    for s in (-1,1):
        K.box(b,(s*.30,0,.015),(.10,D-.08,.03),'wood_dark',.004,'skid')
        for i in range(4):
            z=.075+.135*i+.0665
            K.box(b,(0,s*(w-.045),z),(W-.09,.026,.131),'wood',.005,'plank'); K.box(b,(s*(w-.045),0,z),(.026,D-.118,.131),'wood',.005,'plank')
        for z in (.085,H-.045): K.box(b,(0,s*(w-.017),z),(W-.18,.030,.09),'wood_dark',.006,'frame'); K.box(b,(s*(w-.017),0,z),(.030,D-.18,.09),'wood_dark',.006,'frame')
        a=.045; z0,z1,e=.132,H-.092,.36
        br=[(-e,z0),(-e+a*1.6,z0),(e,z1-a*1.1),(e,z1),(e-a*1.6,z1),(-e,z0+a*1.1)]
        K.prism(b,br,'wood_dark','y',s*(w-.0315),s*(w-.008),.004,name='brace'); K.prism(b,br,'wood_dark','x',s*(w-.0315),s*(w-.008),.004,name='brace')
        for t in (-1,1):
            K.box(b,(s*(w-.045),t*(w-.045),H/2+.015),(.09,.09,H-.03),'wood_dark',.008,'post')
            for z in (.085,H-.045):
                L=[(s*(w+.004),t*(w+.004)),(s*(w-.13),t*(w+.004)),(s*(w-.13),t*(w-.0015)),(s*(w-.0015),t*(w-.0015)),(s*(w-.0015),t*(w-.13)),(s*(w+.004),t*(w-.13))]
                K.prism(b,L,'edge_metal','z',z-.05,z+.05,.002,name='metal_corner')
                for q in (.03,.10): K.cyl(b,(s*(w-q),t*(w+.0045),z),.009,.006,'dark_metal','y',8,name='rivet')
    # glow line under the lid and glowing core inside
    for s in (-1,1): K.box(b,(0,s*(w-.03),H+.004),(W-.22,.016,.010),'glow_cyan',0,'glow_strip'); K.box(b,(s*(w-.03),0,H+.004),(.016,D-.22,.010),'glow_cyan',0,'glow_strip')
    # original marking: arrows up + bar on two sides, modelled as thin plates
    for s in (-1,1):
        for x in (-.25,-.17): K.prism(b,[(x-.009,.385),(x+.009,.385),(x+.009,.445),(x+.027,.445),(x,.485),(x-.027,.445),(x-.009,.445)],'stencil','x',s*(w-.033),s*(w-.0295),name='stencil_arrow')
        K.box(b,(s*(w-.03125),-.21,.365),(.0035,.16,.012),'stencil',0,'stencil_bar')
    c=K.obj('contents',root)
    if not taken:
        for x in (-.2,.2): K.box(c,(x,0,.25),(.28,.62,.34),'dark_metal',.02,'supply_case'); K.box(c,(x,0,.4225),(.20,.05,.006),'glow_cyan',0,'case_light')
    lid=K.obj('lid',root,(0,w-.02,H+.012))           # pivot on the rear hinge line
    for i in range(6): K.box(lid,(-.385+.154*i,-w+.02,.018),(.150,D-.0,.03),'wood',.005,'lid_plank')
    for y in (-.75,-.13): K.box(lid,(0,y,.046),(W-.02,.09,.026),'wood_dark',.006,'lid_batten')
    for x in (-.30,.30): K.box(lid,(x,-w+.02,.0625),(.05,D+.012,.006),'edge_metal',.0015,'lid_strap')
    cy=-w+.02; a,bb=.055,.15; plus=[(-a,-bb),(a,-bb),(a,-a),(bb,-a),(bb,a),(a,a),(a,bb),(-a,bb),(-a,a),(-bb,a),(-bb,-a),(-a,-a)]
    K.cyl(lid,(0,cy,.042),.215,.020,'dark_metal','z',24,.004,'emblem_plate'); K.prism(lid,[(x,y+cy) for x,y in plus],'glow_cyan','z',.0525,.060,.002,name='emblem_plus')
    if open_: K.run('set_transform',object=lid,rotation=[-108,0,0])
    return root
