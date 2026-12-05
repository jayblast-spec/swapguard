#!/usr/bin/env python3
"""Renders docs/demo.mp4 (silent, burned-in captions) from real command output captured in /tmp/demo.
Run the capture commands first (see the shell history in the build notes), then: python3 tools/make_demo.py"""
import json, re, os, subprocess, textwrap, shutil
from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 720
FPS = 10
MONO = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'
SANS = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
SANSB = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
fm = ImageFont.truetype(MONO, 17)
CW = fm.getlength('M')
LH = 21
COLS = int((W - 60) / CW)
BG = (16, 18, 26)
OUT = '/tmp/demo/frames'
shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT)
frames = []  # (path, duration_s)
n = 0

def save(img, dur):
    global n
    p = f'{OUT}/f{n:05d}.png'; img.save(p); n += 1; frames.append((p, dur))

def color_for(line):
    if line.startswith('Verdict: ALLOW'): return (120, 220, 140)
    if line.startswith('Verdict: WARN'): return (240, 200, 90)
    if line.startswith('Verdict: BLOCK'): return (245, 115, 115)
    if '[block]' in line: return (245, 135, 135)
    if '[warn]' in line: return (240, 200, 90)
    if line.startswith('$ '): return (130, 205, 145)
    if line.startswith('→'): return (130, 180, 245)
    if line.startswith('←'): return (200, 205, 220)
    return (222, 226, 236)

def wrap(lines):
    out = []
    for l in lines:
        if len(l) <= COLS: out.append(l); continue
        first = True
        for part in textwrap.wrap(l, COLS - 4, subsequent_indent='    ', break_long_words=True):
            out.append(part)
    return out

def term_frame(lines, caption=None, footer=None):
    img = Image.new('RGB', (W, H), BG); d = ImageDraw.Draw(img)
    d.rectangle((0, 0, W, 34), fill=(30, 34, 48))
    for i, c in enumerate([(240, 100, 100), (240, 200, 90), (110, 210, 130)]):
        d.ellipse((14 + i * 22, 11, 26 + i * 22, 23), fill=c)
    d.text((100, 8), 'swapguard  -  terminal', font=ImageFont.truetype(SANS, 15), fill=(150, 158, 180))
    maxl = (H - 34 - 110 - 14) // LH
    vis = wrap(lines)[-maxl:]
    y = 46
    for l in vis:
        d.text((24, y), l, font=fm, fill=color_for(l)); y += LH
    if caption: draw_caption(d, caption)
    return img

def draw_caption(d, text):
    f = ImageFont.truetype(SANSB, 24)
    wrapped = textwrap.wrap(text, 78)[:3]
    h = 28 * len(wrapped) + 28
    y0 = H - h - 12
    d.rectangle((0, y0, W, H), fill=(0, 0, 0))
    for i, l in enumerate(wrapped):
        d.text((30, y0 + 16 + i * 28), l, font=f, fill=(255, 255, 255))

def card(lines, dur, title=None, foot='Powered by CoinGecko API (coingecko.com/en/api)'):
    img = Image.new('RGB', (W, H), (14, 16, 28)); d = ImageDraw.Draw(img)
    y = 130
    if title:
        d.text((70, 70), title, font=ImageFont.truetype(SANSB, 54), fill=(240, 244, 252)); y = 175
    for l in lines:
        d.text((70, y), l, font=ImageFont.truetype(SANS, 29), fill=(200, 208, 228)); y += 48
    d.text((70, H - 50), foot, font=ImageFont.truetype(SANS, 20), fill=(120, 130, 155))
    save(img, dur)

def typed(cmd, prev, caption):
    cur = list(prev)
    for i in range(0, len(cmd) + 1, 3):
        save(term_frame(cur + ['$ ' + cmd[:i] + '_'], caption), 0.07)
    cur = cur + ['$ ' + cmd]
    save(term_frame(cur, caption), 0.4)
    return cur

def reveal(lines, cur, caption, per=0.12):
    for l in lines:
        cur = cur + [l]
        save(term_frame(cur, caption), per)
    return cur

def hold(cur, caption, dur):
    save(term_frame(cur, caption), dur)

rd = lambda p: open(p).read().rstrip('\n').split('\n')

# ---- numbers from the real runs, for captions
s1 = rd('/tmp/demo/s1.txt'); s2 = rd('/tmp/demo/s2.txt')
code1 = open('/tmp/demo/s1.code').read().strip(); code2 = open('/tmp/demo/s2.code').read().strip()
m = re.search(r'Shortfall vs market: (-?[\d.]+) bps', s1[3]); short1 = m.group(1)
chg = re.search(r'moved (-?[\d.]+)% in 24h', ' '.join(s1)); chg1 = chg.group(1) if chg else 'a lot'
verdict1 = s1[0].split(': ')[1]
m2 = re.search(r'Shortfall vs market: (-?[\d.]+) bps\s+price impact: (-?[\d.]+) bps', s2[3]); short2, imp2 = m2.group(1), m2.group(2)
verdict2 = s2[0].split(': ')[1]

# ---- title and problem
card(['A pre-trade price check for Solana agents.', '', 'Jupiter swap quote  vs  Coingecko market data,', 'with mint data read straight from Solana.', '', 'Silent demo. The captions explain each step.'], 7, title='swapguard')
card(['An agent that moves funds on its own needs a second opinion', 'on its swaps, from somewhere other than the quote itself.', '', 'A route can look fine to the agent that asked for it and still be', 'far from the market price: a thin pool, a stale price,', 'or a token that is not what its name says.', '', 'swapguard answers ALLOW, WARN or BLOCK before anything is signed.'], 12, title='The problem')

# ---- scene 1
cur = typed('node src/cli.ts check --in SOL --out USDC --amount 1', [], 'One swap: 1 SOL into USDC. swapguard gets a Jupiter quote, Coingecko prices for both tokens and the USDC mint from Solana.')
cur = reveal(s1[:8], cur, 'One swap: 1 SOL into USDC. swapguard gets a Jupiter quote, Coingecko prices for both tokens and the USDC mint from Solana.')
hold(cur, f'Verdict {verdict1}. The quote is {short1} bps under the market price, inside the 100 bps limit. But SOL moved {chg1}% in 24h, so prices can drift fast.', 11)
cur = reveal(s1[8:], cur, 'Every figure lists where it came from and when it was read: Coingecko, Jupiter, or the Solana RPC.', per=0.15)
hold(cur, 'Every figure lists where it came from and when it was read: Coingecko, Jupiter, or the Solana RPC.', 9)
cur = reveal([f'(exit code {code1}: 0 allow, 10 warn, 20 block)'], cur, 'Exit codes let a script or another agent branch without parsing text.', per=0.2)
hold(cur, 'Exit codes let a script or another agent branch without parsing text.', 5)

# ---- scene 2
cur = typed('node src/cli.ts check --in SOL --out DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 --amount 5000', [], 'A large trade: 5,000 SOL into BONK, a smaller market.')
cur = reveal(s2[:9], cur, 'A large trade: 5,000 SOL into BONK, a smaller market.', per=0.2)
hold(cur, f'Jupiter reports {imp2} bps of price impact. The Coingecko comparison, a separate source, shows {short2} bps. Both are far past the 100 bps limit.', 10)
cur = reveal([f'(exit code {code2})'], cur, f'Verdict {verdict2}. The agent should not sign this swap.', per=0.2)
hold(cur, f'Verdict {verdict2}. The agent should not sign this swap.', 6)

# ---- scene 3 MCP
mc = [json.loads(l) for l in rd('/tmp/demo/s3.txt')]
res = {x['id']: x for x in mc}
txt = res[3]['result']['content'][0]['text'].split('\n')
mlines = ['$ node src/mcp.ts    # MCP server over stdio', '→ initialize', f"← server: {res[1]['result']['serverInfo']['name']} {res[1]['result']['serverInfo']['version']}", '→ tools/list', f"← tool: {res[2]['result']['tools'][0]['name']}", '→ tools/call check_swap {input_mint: SOL, output_mint: USDC, amount: 2}', '← result:'] + ['    ' + t for t in txt[:5]]
cur = []
cap = 'The same check as an MCP tool, check_swap. An agent calls it before signing and does not sign on BLOCK.'
for i in range(len(mlines)):
    cur = cur + [mlines[i]]
    save(term_frame(cur, cap), 0.55 if i < 7 else 0.4)
hold(cur, cap, 9)

# ---- scene 4 log
logl = rd('/tmp/demo/s4.txt')
cur = typed('cat decisions.jsonl', [], 'Every decision is appended to a log with a SHA-256 of the full report.')
cur = reveal([l for l in logl], cur, 'Every decision is appended to a log with a SHA-256 of the full report.', per=0.5)
hold(cur, 'A later audit can match a logged verdict to the report that produced it. swapguard never holds a key and never signs.', 11)

# ---- scene 5 tests
tl = rd('/tmp/demo/s5.txt')
cur = typed('npm test', [], 'The decision logic is a pure function, tested with fixed inputs.')
cur = reveal(tl, cur, 'The decision logic is a pure function, tested with fixed inputs.', per=0.1)
hold(cur, '13 tests pass: limits, stale prices, thin pools, mint authorities and an MCP smoke test.', 7)

# ---- closing
card(['Coingecko: price, 24h volume, 24h change and price age for both mints.', '  With an API key it also reads the deepest DEX pool for each token.', '', 'Solana: mint accounts (decimals, authorities, Token-2022), Jupiter routes,', '  and an unsigned swap transaction for the agent\'s own wallet to sign.', '', 'Still to come: automatic execution. swapguard only advises.', '', 'github.com/jayblast-spec/swapguard   (MIT)'], 14, title='Where each piece is used')

# ---- encode
with open('/tmp/demo/list.txt', 'w') as f:
    for p, dur in frames:
        f.write(f"file '{p}'\nduration {dur}\n")
    f.write(f"file '{frames[-1][0]}'\n")
total = sum(d for _, d in frames)
print('frames', len(frames), 'seconds', round(total, 1))
os.makedirs('docs', exist_ok=True)
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', '/tmp/demo/list.txt', '-vf', f'fps={FPS},format=yuv420p', '-c:v', 'libx264', '-crf', '24', '-movflags', '+faststart', '-an', 'docs/demo.mp4'], check=True)
