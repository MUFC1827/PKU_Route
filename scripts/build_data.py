"""Rebuild the frozen offline campus dataset from an OpenStreetMap XML extract."""
import argparse
import json
import re
from collections import Counter
from heapq import heappop, heappush
from math import asin, cos, hypot, radians, sin, sqrt
from pathlib import Path
from xml.etree import ElementTree


CAMPUS = 1330709889
EARTH_M = 6371008.8
LON0, LAT0 = 116.303, 39.991
DEG_M = EARTH_M * radians(1)
YES = {'yes', 'permissive', 'designated', 'official'}
NO = {'no', 'private', 'permit', 'customers', 'destination', 'forestry', 'agricultural', 'use_sidepath'}
LOCAL_ROAD = {'living_street', 'service', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary'}
ROAD = LOCAL_ROAD | {'tertiary_link', 'secondary_link', 'primary_link', 'trunk', 'trunk_link'}
WALK = ROAD | {'footway', 'pedestrian', 'path', 'steps', 'track'}
BIKE = ROAD | {'cycleway'}
OBSTACLES = {'block', 'bollard', 'cycle_barrier', 'kerb', 'stile', 'turnstile'}
WALK_ONLY = {'footway', 'path', 'steps', 'pedestrian', 'track'}
# OSM tags the West Gate node foot=yes but its short adjoining links
# cycleway. PKU describes the gate as pedestrian and bicycle access.
WEST_GATE_SHARED_LINKS = {'240825501', '970687426', '970687427'}
WEST_GATE_SOURCE = 'https://news.pku.edu.cn/mtbdnew/284-199411.htm'
BOYA_TOWER = 240825562
BOYA_SOURCE = 'https://fdcb.pku.edu.cn/yyww/wwxx/0322a24e16a748928a26e260ff721b76.htm'
DORM_MAP = 'https://dorm.pku.edu.cn/guide/xsgy_fw/ggylpmt/index2.htm'
DORM_45B = 272303338
DORM_45B_SOURCE = 'https://jjgcb.pku.edu.cn/gcdt/1059jjgcb96629.htm'
PKU_LAND_USE = 'https://zys.pku.edu.cn/web_zys/htmlsub/h30.html'
PKU_CAMPUS_MAP = 'https://www.pku.edu.cn/visit.html#p2'
NSD_CAMPUS_SOURCE = 'https://nsd.pku.edu.cn/czy/czyjctj/515984.htm'
ENG_CAMPUS_SOURCE = 'https://zwb.pku.edu.cn/zwdt/xwdt/50120zwb377789.htm'


def tags(element):
    return {tag.get('k'): tag.get('v') for tag in element.findall('tag')}


def refs(way):
    return [int(node.get('ref')) for node in way.findall('nd')]


def project(point):
    lon, lat = point
    return [round((lon - LON0) * DEG_M * cos(radians(LAT0)), 2), round((lat - LAT0) * DEG_M, 2)]


def distance(a, b):
    lon1, lat1 = map(radians, a)
    lon2, lat2 = map(radians, b)
    haversine = sin((lat2-lat1)/2) ** 2 + cos(lat1)*cos(lat2)*sin((lon2-lon1)/2) ** 2
    return 2 * EARTH_M * asin(sqrt(haversine))


def contains(point, ring):
    x, y = point
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        dx, dy = x2 - x1, y2 - y1
        tolerance = 1e-9
        if hypot(dx, dy) > 0 and abs((x-x1)*dy-(y-y1)*dx) <= tolerance * hypot(dx, dy):
            if min(x1, x2) - tolerance <= x <= max(x1, x2) + tolerance and min(y1, y2) - tolerance <= y <= max(y1, y2) + tolerance:
                return True
        if (y1 > y) != (y2 > y) and x < x1 + (y-y1)*dx/dy:
            inside = not inside
    return inside


def motor_access(properties):
    return next((properties[k] for k in ('motorcar', 'motor_vehicle', 'vehicle') if k in properties), None)


def permitted(properties, access_key, by_default):
    access = motor_access(properties) if access_key == 'motorcar' else properties.get(access_key)
    if access in YES:
        return True
    if access in NO or properties.get('access') in NO:
        return False
    return by_default


def way_modes(properties):
    highway = properties.get('highway')
    if not highway or highway not in WALK | BIKE or properties.get('area') == 'yes' or properties.get('indoor') == 'yes':
        return 0, 0
    forward, backward = 0, 0
    # Trunk carriageways and motorway-style ramps require explicit pedestrian
    # or bicycle permission. Dedicated sidewalks are separate OSM ways.
    active_road = highway not in {'trunk', 'trunk_link', 'primary_link', 'secondary_link'} and properties.get('motorroad') != 'yes'
    for key, bit, normal in [('foot', 1, highway in WALK and active_road), ('bicycle', 2, highway in BIKE and active_road), ('motorcar', 4, highway in ROAD)]:
        if key != 'foot' and highway in WALK_ONLY:
            continue
        if key == 'motorcar' and highway not in ROAD:
            continue
        if not permitted(properties, key, normal):
            continue
        common = properties.get('oneway', 'yes' if properties.get('junction') == 'roundabout' else 'no')
        if key == 'motorcar':
            sided = properties.get('oneway:motorcar', properties.get('oneway:motor_vehicle', common))
        elif key == 'foot':
            sided = properties.get('oneway:foot', 'no')
        else:
            sided = properties.get('oneway:bicycle', common)
        if sided != '-1' and properties.get(f'{key}:forward') not in NO:
            forward |= bit
        if sided not in {'yes', '1', 'true'} and properties.get(f'{key}:backward') not in NO:
            backward |= bit
    return forward, backward


def node_modes(properties):
    mask = 7
    if properties.get('foot') in NO:
        mask &= ~1
    if properties.get('bicycle') in NO or (properties.get('barrier') in {'stile', 'turnstile'} and properties.get('bicycle') not in YES):
        mask &= ~2
    if motor_access(properties) in NO or (properties.get('barrier') in OBSTACLES and motor_access(properties) not in YES):
        mask &= ~4
    if properties.get('access') in NO:
        explicit = (1 if properties.get('foot') in YES else 0) | (2 if properties.get('bicycle') in YES else 0) | (4 if motor_access(properties) in YES else 0)
        mask &= explicit
    return mask


def ring_members(relation, ways, role='outer'):
    fragments = [refs(ways[wid]) for member in relation.findall('member')
                 if member.get('type') == 'way' and member.get('role') == role
                 and (wid := int(member.get('ref'))) in ways]
    assembled = []
    while fragments:
        chain = fragments.pop()
        while chain[0] != chain[-1]:
            for i, part in enumerate(fragments):
                if chain[-1] in (part[0], part[-1]):
                    tail = fragments.pop(i)
                    chain.extend((tail if tail[0] == chain[-1] else tail[::-1])[1:])
                    break
            else:
                break
        if chain[0] == chain[-1] and len(chain) >= 4:
            assembled.append(chain)
    return assembled


def building_height(properties):
    height = re.fullmatch(r'(\d+(?:\.\d+)?)\s*m?', properties.get('height', ''))
    if height and float(height.group(1)) > 0:
        return float(height.group(1)), 'osm-height'
    levels = properties.get('building:levels', '')
    if levels.isdigit() and int(levels) > 0:
        return round(int(levels)*3.3, 1), 'estimated-levels'
    return 9, 'schematic'


def build_campus_links(areas, nodes, edges):
    """Find a small forest of real walkable links between nearby parcels."""
    parents = list(range(len(areas)))

    def representative(area):
        while parents[area] != area:
            parents[area] = parents[parents[area]]
            area = parents[area]
        return area

    def connect(a, b):
        a, b = representative(a), representative(b)
        if a == b:
            return False
        parents[max(a, b)] = min(a, b)
        return True

    for i, first in enumerate(areas):
        for j in range(i):
            second = areas[j]
            if any(contains(point, second['ring']) for point in first['ring']) or any(
                    contains(point, first['ring']) for point in second['ring']):
                connect(i, j)

    adj = [[] for _ in nodes]
    for i, (a, b, meters, forward, backward, *_) in enumerate(edges):
        if forward & backward & 1:
            adj[a].append((b, meters, i))
            adj[b].append((a, meters, i))

    bounds = []
    for i, area in enumerate(areas):
        xs, ys = zip(*area['ring'])
        bounds.append((min(xs), min(ys), max(xs), max(ys), i))
    distances = [float('inf')] * len(nodes)
    owners = [None] * len(nodes)
    previous = [None] * len(nodes)
    queue = []
    for node, (_, x, y) in enumerate(nodes):
        if not adj[node]:
            continue
        for left, bottom, right, top, i in bounds:
            if left <= x <= right and bottom <= y <= top and contains((x, y), areas[i]['ring']):
                distances[node] = 0
                owners[node] = i
                heappush(queue, (0, node))
                break
    while queue:
        distance_to_area, a = heappop(queue)
        if distance_to_area != distances[a]:
            continue
        for b, meters, edge in adj[a]:
            alternative = distance_to_area + meters
            if alternative < distances[b]:
                distances[b] = alternative
                owners[b] = owners[a]
                previous[b] = (a, edge)
                heappush(queue, (alternative, b))

    # A boundary edge of the walking graph's nearest-parcel partition
    # connects two real paths, one from each parcel. Keep the cheapest
    # such connection for each pair of currently distinct parcel groups.
    candidates = {}
    for index, (a, b, meters, forward, backward, *_) in enumerate(edges):
        if not forward & backward & 1 or owners[a] is None or owners[b] is None:
            continue
        key = tuple(sorted((representative(owners[a]), representative(owners[b]))))
        if key[0] == key[1]:
            continue
        cost = distances[a] + meters + distances[b]
        candidate = (cost, index, a, b)
        if key not in candidates or candidate < candidates[key]:
            candidates[key] = candidate

    def path_to_parcel(node):
        vertices, indices = [node], []
        while previous[node] is not None:
            node, edge = previous[node]
            vertices.append(node)
            indices.append(edge)
        return vertices, indices

    links = []
    for cost, joining_edge, a, b in sorted(candidates.values()):
        # Extremely long detours are useful for routing, but not as a
        # graphical link between neighboring campus parcels.
        if cost > 450 or not connect(owners[a], owners[b]):
            continue
        left, left_edges = path_to_parcel(a)
        right, right_edges = path_to_parcel(b)
        source, target = owners[a], owners[b]
        links.append({'from': areas[source]['id'], 'to': areas[target]['id'],
                      'fromArea': source, 'toArea': target, 'width': 18,
                      'points': [nodes[node][1:] for node in left[::-1] + right],
                      'edges': left_edges[::-1] + [joining_edge] + right_edges})
    return links


SPORT_LABELS = {'track': '田径场', 'soccer': '足球场', 'basketball': '篮球场', 'volleyball': '排球场',
                'tennis': '网球场', 'badminton': '羽毛球场', 'multi': '多功能运动场',
                'stadium': '体育场', 'fitness': '健身场地'}
SPORT_TYPES = {'running': 'track', 'athletics': 'track', 'football': 'soccer', 'futsal': 'soccer',
               'fitness': 'fitness', 'exercise': 'fitness', 'soccer': 'soccer', 'basketball': 'basketball',
               'volleyball': 'volleyball', 'tennis': 'tennis', 'badminton': 'badminton'}


def sports_kind(properties):
    leisure = properties.get('leisure')
    if leisure == 'track':
        return 'track'
    if leisure == 'stadium':
        return 'stadium'
    if leisure == 'fitness_station':
        return 'fitness'
    if leisure != 'pitch':
        return None
    kinds = properties.get('sport', '').split(';')
    return SPORT_TYPES.get(kinds[0], 'multi') if len(kinds) == 1 else 'multi'


PLACES = [
    ('gate-west', '西门', '校门', 'node', 1422005424, ['北大西门', '北京大学西门', '西校门']),
    ('gate-east', '东门', '校门', 'node', 2748949454, ['北大东门', '主东门']),
    ('gate-east-side', '东侧门', '校门', 'node', 3087450720, ['北大东侧门', '访客入口']),
    ('gate-east-small', '小东门', '校门', 'node', 10080038172, ['北大小东门']),
    ('gate-south', '南门', '校门', 'node', 380722026, ['北大南门']),
    ('gate-southeast', '东南门', '校门', 'node', 6018578781, ['北大东南门']),
    ('library', '北京大学图书馆东侧', '学习', 'relation', 3249649, ['图书馆', '北大图书馆', '图书馆东门', '总图']),
    ('teaching-1', '第一教学楼', '教学', 'way', 226702307, ['一教', '1教']),
    ('teaching-2', '第二教学楼', '教学', 'way', 240825557, ['二教', '2教', '李兆基楼', '2教学楼']),
    ('science', '理科教学楼', '教学', 'way', 444991872, ['理教', '黄廷方楼']),
    ('hall', '百周年纪念讲堂', '地标', 'way', 188711087, ['百讲', '百年讲堂', '讲堂']),
    ('tower', '博雅塔', '景观', 'way', 240825562, ['一塔湖图']),
    ('gym', '邱德拔体育馆', '运动', 'way', 33457546, ['邱德拔', '邱德拔北广场', '体育馆']),
    ('gym-1', '第一体育馆', '运动', 'way', 240832226, ['一体']),
    ('gym-2', '第二体育馆', '运动', 'way', 226703041, ['二体']),
    ('museum', '校史馆', '地标', 'way', 226704254, ['北大校史馆']),
    ('newsun', '新太阳学生中心', '服务', 'way', 445016209, ['新太阳']),
    ('jingyuan', '静园', '景观', 'way', 226703004, ['静园草坪']),
    ('langrun', '朗润园', '园林', 'node', 10295028975, ['致福轩', '新结构经济学研究院', '国发院朗润园旧址']),
    ('nongyuan', '农园餐厅', '餐饮', 'relation', 21822650, ['农园', '农园食堂']),
    ('jiayuan', '家园食堂', '餐饮', 'way', 444894329, ['家园', '餐饮综合楼']),
    ('yiyuan', '艺园餐厅', '餐饮', 'way', 188712163, ['艺园', '艺园食堂']),
    ('shaoyuan', '勺园食堂', '餐饮', 'way', 445016203, ['勺园']),
    ('tongyuan', '佟园餐厅', '餐饮', 'way', 445016204, ['佟园', '清真食堂']),
    ('xueyi', '学一食堂', '餐饮', 'way', 372945805, ['学一']),
    ('xuewu', '学五食堂', '餐饮', 'way', 240832243, ['学五']),
    ('yannan', '燕南食堂', '餐饮', 'way', 446944417, ['燕南', '燕南美食']),
    ('songlin', '松林餐厅', '餐饮', 'way', 444894328, ['松林']),
    ('guanghua-1', '光华管理学院1号楼', '教学', 'relation', 13068022, ['光华一号楼', '光华1']),
    ('guanghua-2', '光华管理学院2号楼', '教学', 'way', 240825568, ['光华二号楼', '光华2']),
]


SURROUNDINGS = [
    ('global-village', '中关新园', '园区', 'relation', 17308247, ['北大中关新园', '中关新园校区', '中关新园宾馆']),
    ('chengze', '承泽园', '园区', 'relation', 17308238, ['北京大学承泽园', '承泽园社区']),
    ('changchun', '畅春园', '园区', 'relation', 17308236, ['北京大学畅春园', '畅春园社区']),
    ('changchun-new', '畅春新园', '园区', 'way', 628052920, ['北大畅春新园', '畅春新园宿舍']),
    ('weixiu', '蔚秀园', '园区', 'relation', 17308235, ['北大蔚秀园', '蔚秀园社区']),
    ('yandong', '燕东园', '园区', 'relation', 17308243, ['燕东园社区', '北京大学燕东园']),
    ('zhongguanyuan-north', '中关园北区', '园区', 'relation', 17308245, ['中关园', '北大中关园北区']),
    ('zhongguanyuan-south', '中关园南区', '园区', 'relation', 17308248, ['北大中关园南区']),
    ('nsd', '国家发展研究院（承泽园）', '教学', 'relation', 17308239, ['国家发展研究院', '北大国发院', '国发院', '承泽园院区', '国发院西校区']),
    ('physics', '物理学院', '教学', 'relation', 17308240, ['北大物理学院', '物院', '物理学院园区']),
    ('chemistry', '化学与分子工程学院', '教学', 'relation', 17308246, ['化院', '北大化学学院', '化学学院']),
    ('engineering-east', '工学院（燕东新园）', '教学', 'relation', 17308242, ['燕东新园', '新燕东园', '新奥工学大楼', '北大工学院东区']),
    ('yanyuan-building', '燕园大厦', '地标', 'way', 680594294, ['北大燕园大厦']),
    ('changchun-dining', '畅春园食堂', '餐饮', 'way', 849765887, ['畅春园餐厅']),
    ('gate-west-side', '西侧门', '校门', 'node', 380721886, ['北大西侧门', '西侧机动车门']),
    ('gate-southwest', '西南门', '校门', 'node', 2485149510, ['北大西南门']),
]

# The office supplies a schematic, not a surveyed entrance. Anchor near
# Zhongguancun North Street's east-side sidewalk, south of the southeast gate.
WICT_APPROXIMATE = (116.31014, 39.98842)
WICT_SOURCE = 'https://wict.pku.edu.cn/gywm/lxwm1/index.htm'
ACADEMIC_PARCELS = {'nsd': NSD_CAMPUS_SOURCE, 'physics': 'https://110.phy.pku.edu.cn/info/1057/1114.htm',
                    'chemistry': 'https://www.chem.pku.edu.cn/bgfwdh/bgdh/index.htm', 'engineering-east': ENG_CAMPUS_SOURCE}


def build(osm_path, version):
    root = ElementTree.parse(osm_path).getroot()
    nodes = {int(e.get('id')): e for e in root.findall('node')}
    ways = {int(e.get('id')): e for e in root.findall('way')}
    relations = {int(e.get('id')): e for e in root.findall('relation')}
    points = {ident: (float(e.get('lon')), float(e.get('lat'))) for ident, e in nodes.items()}
    boundary = [points[id] for id in refs(ways[CAMPUS])]
    limits = root.find('bounds')
    if limits is None:
        raise ValueError('The OSM extract must retain its source bounding box.')
    west, south, east, north = (float(limits.get(key)) for key in ('minlon', 'minlat', 'maxlon', 'maxlat'))
    coverage = [(west, south), (east, south), (east, north), (west, north), (west, south)]
    in_scope = {ident for ident, (lon, lat) in points.items() if west <= lon <= east and south <= lat <= north}
    node_access = {ident: node_modes(tags(nodes[ident])) for ident in in_scope}

    road_segments = []
    named_roads = {}
    for way in ways.values():
        properties = tags(way)
        if way.get('id') in WEST_GATE_SHARED_LINKS and 'foot' not in properties:
            properties['foot'] = 'yes'
        forward, backward = way_modes(properties)
        if not (forward | backward):
            continue
        line = refs(way)
        for a, b in zip(line, line[1:]):
            if a == b or a not in in_scope or b not in in_scope:
                continue
            permitted_on_both = node_access[a] & node_access[b]
            if not ((forward | backward) & permitted_on_both):
                continue
            length = distance(points[a], points[b])
            if length <= 0.01:
                continue
            road_segments.append([a, b, round(length, 3), forward & permitted_on_both, backward & permitted_on_both,
                                  properties['highway'], properties.get('name', ''), way.get('id')])
            if properties.get('name'):
                for ident in (a, b):
                    named_roads.setdefault(ident, set()).add(properties['name'])
    used = sorted({node for segment in road_segments for node in segment[:2]})
    indexes = {node: i for i, node in enumerate(used)}
    graph_nodes = [[str(node), *project(points[node])] for node in used]
    graph_edges = [[indexes[a], indexes[b], *rest] for a, b, *rest in road_segments]

    headings = list(PLACES) + [entry for entry in SURROUNDINGS if entry[4] in {'node': nodes, 'way': ways, 'relation': relations}[entry[3]]]
    buildings = []

    def add_building(geometry, properties, way_id=None):
        if len(geometry) < 4 or geometry[0] != geometry[-1] or not all(node in points for node in geometry):
            return
        if not any(node in in_scope for node in geometry):
            return
        height, basis = building_height(properties)
        record = {'ring': [project(points[node]) for node in geometry], 'height': height,
                  'heightBasis': basis, 'name': properties.get('name:zh', properties.get('name', ''))}
        if way_id == BOYA_TOWER:
            record.update({'height': 37, 'heightBasis': 'pku-heritage', 'shape': 'pagoda', 'tiers': 13, 'source': BOYA_SOURCE})
        if way_id == DORM_45B:
            record.update({'height': 19.9, 'heightBasis': 'pku-construction', 'source': DORM_45B_SOURCE})
        buildings.append(record)

    for wid, way in ways.items():
        properties = tags(way)
        category = properties.get('building')
        if not category or category == 'no':
            continue
        line = refs(way)
        add_building(line, properties, wid)
        name = properties.get('name', '')
        label = re.fullmatch(r'(\d{2})([甲乙])?\s*(?:号?楼)?', name)
        if label and category in {'apartments', 'dormitory'} and any(node in in_scope and contains(points[node], boundary) for node in line):
            number, suffix = label.group(1), label.group(2) or ''
            title = f'{number}{suffix}'
            aliases = [title, f'{title}楼', f'{title}号楼', f'宿舍{title}', f'{title}楼宿舍', f'{title}号宿舍', f'燕园{title}号楼']
            letter = {'甲': 'a', '乙': 'b'}.get(suffix, '')
            if letter:
                aliases.extend([f'{number}{letter.upper()}', f'{number}{letter.upper()}楼', f'{number}{letter.upper()}号楼'])
            headings.append((f'dorm-{number}{letter}', f'燕园{title}楼', '宿舍', 'way', wid, aliases))

    for relation in relations.values():
        properties = tags(relation)
        if properties.get('building') not in {None, 'no'}:
            for ring in ring_members(relation, ways):
                add_building(ring, properties)

    parks = []
    for way in ways.values():
        properties = tags(way)
        if properties.get('leisure') not in {'garden', 'park'} and properties.get('natural') not in {'wood', 'scrub'} and properties.get('landuse') not in {'forest', 'grass'}:
            continue
        ring = refs(way)
        if len(ring) >= 4 and ring[0] == ring[-1] and all(node in points for node in ring) and any(node in in_scope for node in ring):
            parks.append([project(points[node]) for node in ring])

    lake = relations[21716245]
    water_rings = ring_members(lake, ways)
    lake_islands = ring_members(lake, ways, 'inner')
    water_members = {int(member.get('ref')) for member in lake.findall('member') if member.get('type') == 'way'}
    for ident, way in ways.items():
        if ident in water_members:
            continue
        properties = tags(way)
        if properties.get('natural') != 'water' and properties.get('waterway') != 'riverbank':
            continue
        ring = refs(way)
        if len(ring) >= 4 and ring[0] == ring[-1] and all(node in points for node in ring) and any(node in in_scope for node in ring):
            water_rings.append(ring)
    for ident, relation in relations.items():
        if ident == 21716245 or tags(relation).get('natural') != 'water':
            continue
        for ring in ring_members(relation, ways):
            if all(node in points for node in ring) and any(node in in_scope for node in ring):
                water_rings.append(ring)

    def geometry(typ, ident):
        if typ == 'node':
            return [ident]
        if typ == 'way':
            return refs(ways[ident])[:-1]
        return [node for ring in ring_members(relations[ident], ways) for node in ring[:-1]]

    places = []
    areas = [{'name': '燕园主校区', 'id': 'main-campus', 'scope': 'main',
              'source': PKU_CAMPUS_MAP, 'geometrySource': f'way/{CAMPUS}',
              'ring': [project(point) for point in boundary]}]
    for ident, name, kind, typ, source, aliases in headings:
        shape = [nid for nid in geometry(typ, source) if nid in points]
        if not shape:
            continue
        center = tuple(sum(points[nid][axis] for nid in shape) / len(shape) for axis in range(2))
        entries = [nid for nid in shape if tags(nodes[nid]).get('entrance') not in {None, 'no', 'exit'}
                   or tags(nodes[nid]).get('barrier') in {'gate', 'border_control', 'lift_gate'}]
        known = (typ == 'node' and kind == '校门') or bool(entries)
        if typ == 'node':
            anchors = [center]
        elif entries:
            anchors = [points[nid] for nid in entries]
        elif ident == 'library':
            eastern = max(points[nid][0] for nid in shape)
            anchors = [points[nid] for nid in shape if points[nid][0] >= eastern - .00020]
        else:
            anchors = [points[nid] for nid in shape]
        if kind == '园区' or ident in ACADEMIC_PARCELS:
            rings = [refs(ways[source])] if typ == 'way' else ring_members(relations[source], ways)
            for ring in rings:
                if all(nid in points for nid in ring):
                    areas.append({'id': ident, 'name': name, 'scope': 'pku-site',
                                  'source': ACADEMIC_PARCELS.get(ident, PKU_LAND_USE),
                                  'geometrySource': f'{typ}/{source}', 'ring': [project(points[nid]) for nid in ring]})
        place = {'id': ident, 'name': name, 'kind': kind, 'aliases': aliases, 'position': project(center),
                 'anchors': [project(point) for point in anchors], 'knownEntrance': known,
                 'source': f'{typ}/{source}'}
        if ident in {'dorm-45a', 'dorm-45b'}:
            place['nameSource'] = DORM_MAP
        if ident in ACADEMIC_PARCELS:
            place['nameSource'] = ACADEMIC_PARCELS[ident]
        if ident == 'langrun':
            place['nameSource'] = NSD_CAMPUS_SOURCE
        places.append(place)

    if west <= WICT_APPROXIMATE[0] <= east and south <= WICT_APPROXIMATE[1] <= north:
        position = project(WICT_APPROXIMATE)
        places.append({'id': 'wict', 'name': '王选计算机研究所附近', 'kind': '教学',
                       'aliases': ['王选所', '王选研究所', '王选计算机研究所', '北大王选所', '计算机科学技术研究所'],
                       'position': position, 'anchors': [position], 'knownEntrance': False, 'source': WICT_SOURCE})

    area_bounds = []
    for area in areas:
        ring = area['ring']
        xs, ys = zip(*ring)
        area_bounds.append((area['scope'], min(xs), min(ys), max(xs), max(ys), ring))

    def campus_scope(point):
        x, y = point
        for scope, xmin, ymin, xmax, ymax, ring in area_bounds:
            if xmin <= x <= xmax and ymin <= y <= ymax and contains(point, ring):
                return scope
        return None

    def campus_footprint(ring):
        return any(campus_scope(point) for point in ring)

    def is_campus_segment(edge):
        a, b = edge[:2]
        _, x1, y1 = graph_nodes[a]
        _, x2, y2 = graph_nodes[b]
        return campus_scope(((x1 + x2) / 2, (y1 + y2) / 2)) is not None

    # Preserve city connections for routing while keeping the default
    # scenery limited to documented university parcels.
    map_edges = [index for index, edge in enumerate(graph_edges) if is_campus_segment(edge)]
    campus_links = build_campus_links(areas, graph_nodes, graph_edges)
    buildings = [building for building in buildings if campus_footprint(building['ring'])]
    parks = [ring for ring in parks if campus_footprint(ring)]
    campus_water = [[project(points[node]) for node in ring] for ring in water_rings]

    sports = []

    def add_venue(source, outline, properties, kind):
        if len(outline) < 4 or outline[0] != outline[-1] or not all(node in points for node in outline):
            return
        ring = [project(points[node]) for node in outline]
        if not campus_footprint(ring):
            return
        area = abs(sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(ring, ring[1:]))) / 2
        if area < 12:
            return
        official_name = properties.get('name:zh', properties.get('name', ''))
        name = official_name or SPORT_LABELS[kind]
        if name == 'Basketball Court':
            name = '篮球场'
        sports.append({'id': source, 'name': name, 'kind': kind, 'ring': ring, 'area': round(area, 1)})
        if official_name or kind == 'volleyball':
            vertices = ring[:-1]
            position = [round(sum(point[axis] for point in vertices) / len(vertices), 2) for axis in range(2)]
            place_id = 'sport-' + source.replace('/', '-')
            places.append({'id': place_id, 'name': name, 'kind': '运动', 'aliases': [], 'position': position,
                           'anchors': vertices, 'knownEntrance': False, 'source': source})

    for ident, way in ways.items():
        properties = tags(way)
        kind = sports_kind(properties)
        if kind:
            add_venue(f'way/{ident}', refs(way), properties, kind)
    for ident, relation in relations.items():
        properties = tags(relation)
        kind = sports_kind(properties)
        if kind:
            for i, outline in enumerate(ring_members(relation, ways)):
                add_venue(f'relation/{ident}/{i}', outline, properties, kind)
    sports.sort(key=lambda venue: -venue['area'])

    for place in places:
        place['campusScope'] = 'main-gate' if place['kind'] == '校门' else (campus_scope(place['position']) or 'outside')

    signals = []
    trees = []
    for ident in sorted(in_scope):
        properties = tags(nodes[ident])
        if properties.get('natural') == 'tree':
            recorded = re.fullmatch(r'(\d+(?:\.\d+)?)\s*m?', properties.get('height', ''))
            x, y = project(points[ident])
            if campus_scope((x, y)):
                trees.append({'id': str(ident), 'x': x, 'y': y,
                              'height': float(recorded.group(1)) if recorded else None})
        if properties.get('highway') != 'traffic_signals' and properties.get('crossing') != 'traffic_signals' and properties.get('crossing:signals') != 'yes':
            continue
        label = properties.get('name') or ' / '.join(sorted(named_roads.get(ident, ()))) or '交通信号灯'
        x, y = project(points[ident])
        signals.append({'id': str(ident), 'x': x, 'y': y, 'name': label,
                        'withinCampus': campus_scope((x, y)) is not None})

    return {'snapshot': version, 'source': 'https://www.openstreetmap.org/way/1330709889',
            'license': 'https://opendatacommons.org/licenses/odbl/1-0/',
            'attribution': '© OpenStreetMap contributors',
            'sources': {'westGate': WEST_GATE_SOURCE, 'boyaTower': BOYA_SOURCE, 'wict': WICT_SOURCE,
                        'campus': PKU_CAMPUS_MAP, 'landUse': PKU_LAND_USE, 'nsd': NSD_CAMPUS_SOURCE, 'dorms': DORM_MAP},
            'nodes': graph_nodes, 'edges': graph_edges, 'mapEdges': map_edges, 'campusLinks': campus_links,
            'places': places, 'buildings': buildings, 'parks': parks, 'sports': sports,
            'coverage': [project(point) for point in coverage], 'areas': areas, 'signals': signals, 'trees': trees,
            'boundary': [project(point) for point in boundary],
            'water': [ring for ring in campus_water if campus_footprint(ring)],
            'waterHoles': [[project(points[node]) for node in ring] for ring in lake_islands]}


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument('osm', type=Path)
    options.add_argument('--snapshot', required=True)
    options.add_argument('--out', type=Path, default=Path('dist/data.js'))
    args = options.parse_args()
    data = build(args.osm, args.snapshot)
    args.out.write_text('/* © OpenStreetMap contributors. Data derived under ODbL 1.0. */\nwindow.YANYUAN = ' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ';\n', encoding='utf-8', newline='\n')
    print({field: len(data[field]) for field in ('nodes', 'edges', 'mapEdges', 'campusLinks', 'places', 'buildings', 'areas', 'sports', 'signals', 'trees')})
    print('road segments by mode:', {mode: sum(bool((edge[3] | edge[4]) & bit) for edge in data['edges'])
                                            for mode, bit in [('walk', 1), ('bike', 2), ('car', 4)]})
    print('searched places:', dict(Counter(place['kind'] for place in data['places'])))


if __name__ == '__main__':
    main()
