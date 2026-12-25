import json, re, math, sys

root = r'X:\双人游戏'
txt = open(root + r'\public\js\audio.js', encoding='utf-8').read()
block = re.search(r'const SFX_LEVEL = \{(.*?)\n\};', txt, re.S).group(1)
cur = {}
for m in re.finditer(r"(?:'([^']+)'|([A-Za-z0-9_-]+))\s*:\s*([0-9.]+)", block):
    name = m.group(1) or m.group(2)
    cur[name] = float(m.group(3))
live = json.load(open(root + r'\scripts\audio\qa\live-levels.json', encoding='utf-8'))
meas = {r['name']: r['median'] for r in live['rows']}
targets = {
    'gunshot': -2.5, 'goal': -2.5, 'ui-victory': -3.5, 'explode': -3.0, 'heartbeat': -6.0,
    'hit': -5.0, 'ui-defeat': -5.0, 'alarm': -7.0, 'ui-go': -5.0, 'fail': -8.0,
    'ui-countdown': -7.5, 'ui-error': -8.0, 'bounce': -7.0, 'tick': -9.0, 'miss': -5.5,
    'ui-copy': -9.0, 'ui-close': -8.0, 'ui-open': -8.0, 'ui-ready': -8.5, 'ui-join': -8.0,
    'ui-unready': -11.0, 'ui-click': -10.5, 'ui-hover': -15.0,
    'perfect': -8.0, 'great': -9.0, 'good': -10.0, 'combo': -6.5, 'powerup': -8.5,
    'shoot': -8.0, 'splat': -6.5, 'dash': -8.0, 'whoosh': -10.5, 'spawn': -8.0,
    'ricochet': -7.5, 'feint': -8.5, 'ui-tick': -8.0,
    # Season 2 新预设的目标实时峰值
    'chop': -10.0, 'sizzle': -10.5, 'serve': -8.5, 'coin': -10.0,
    'build': -9.5, 'upgrade': -8.0, 'portal': -9.0,
}
print('name           cur    meas   target  new    delta')
new = {}
for name, c in cur.items():
    m = meas[name]
    t = targets[name]
    f = 10 ** ((t - (20 * math.log10(m))) / 20)
    nv = c * f
    new[name] = nv
    print(f'{name:<14} {c:<6} {20*math.log10(m):6.1f} {t:7.1f} {nv:6.2f} {20*math.log10(f):6.1f}')
print('\n--- new table ---')
for name in cur:
    print(f"  '{name}': {new[name]:.2f},")
