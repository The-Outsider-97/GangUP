import json,sys
from units import *; from props import *
O='out/'
# footprints that together fill every cover of the six maps (src/engine/arena.ts) exactly
SIZES=((2,3),(2,4),(2,5),(2,6),(3,3),(3,4),(3,6))
stats={}
for nm,main in (('minion',False),('main',True)) if '--containers' not in sys.argv else ():
    for team,c in (('red','#A81418'),('green','#1C6B33')):
        for ps in (('stowed','gun','sword','swing') if team=='red' else ('gun',)):
            K=unit(nm,main,c); K.pose(poses(main)[ps]); i=K.save(O+'%s_%s_%s.sgeo'%(nm,team,ps)); stats[nm]=i['triangles']
    # exploded: chunks pushed out from the wheel centre
    K=unit(nm,main); K.pose(poses(main)['gun'])
    d={'chunk_01_hood_R':(-.17,-.16,.20),'chunk_02_hood_L':(.17,-.16,.20),'chunk_03_roof':(0,.10,.34),'chunk_04_pillar_R':(-.26,0,.0),'chunk_05_pillar_L':(.26,0,0),'chunk_06_housing':(0,.34,.02),'chunk_07_side_R':(-.30,.20,.06),'chunk_08_side_L':(.30,.20,.06)}
    K.pose({k:(v,None) for k,v in d.items()})
    K.pose({'gun':((0,.13,1.10),(0,0,0)),'sensor':((0,-.52,.98),(0,0,0)),'shield':((0,1.0,.42),None),'arm_R':((-.80,.36,.40),None),'arm_L':((.80,.36,.40),None),'sword_R':((-.80,-.05,.478),None),'sword_L':((.80,-.05,.478),None)})
    if main: K.pose({'crest':((0,.25,1.22),None),'antenna_R':((-.29,.2,1.22),None),'antenna_L':((.29,.2,1.22),None)})
    K.save(O+nm+'_chunks.sgeo')
for W,L in (SIZES if '--all' in sys.argv or '--containers' in sys.argv else ()):
    K=Kit('container_%dx%d'%(W,L)); container(K,W,L,2.2); stats['container_%dx%d'%(W,L)]=K.save(O+'container_%dx%d.sgeo'%(W,L))['triangles']
for n,o,t in () if '--units' in sys.argv or '--containers' in sys.argv else (('closed',0,0),('open',1,0),('collected',1,1)):
    K=Kit('crate'); crate(K,None,o,t); stats['crate']=K.save(O+'crate_%s.sgeo'%n)['triangles']
json.dump(stats,open(O+'stats.json','w'))
