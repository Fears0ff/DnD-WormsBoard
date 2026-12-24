"""Генерация public/invite-og.png (1200x630) — OG-превью инвайт-ссылки."""

from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
BG = (16, 26, 21)          # #101a15 — фон приложения
GRID = (143, 185, 150)     # #8fb996
TEXT = (226, 236, 221)     # #e2ecdd
ACCENT = (143, 185, 150)
MONSTER = (169, 83, 69)    # #a95345

img = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(img, "RGBA")

# Сетка игрового поля
for x in range(0, W + 1, 60):
    d.line([(x, 0), (x, H)], fill=GRID + (14,), width=1)
for y in range(0, H + 1, 60):
    d.line([(0, y), (W, y)], fill=GRID + (14,), width=1)

# Два наслоённых «токена» сверху по центру
cx, cy, r = W // 2, 150, 56
d.ellipse([cx - r - 34, cy - r + 22, cx + r - 34, cy + r + 22], fill=MONSTER + (235,))
d.ellipse([cx - r + 34, cy - r - 16, cx + r + 34, cy + r - 16], fill=ACCENT + (255,))
d.ellipse([cx - r + 34, cy - r - 16, cx + r + 34, cy + r - 16], outline=(215, 230, 210, 255), width=4)

font_bold = ImageFont.truetype("C:/Windows/Fonts/segoeuib.ttf", 92)
font_sub = ImageFont.truetype("C:/Windows/Fonts/segoeui.ttf", 32)

title = "Воу-Воу Нихуя себе"
sub = "Приглашение за игровой стол · DnD WormsBoard"

tw = d.textlength(title, font=font_bold)
d.text(((W - tw) / 2, 285), title, font=font_bold, fill=TEXT)

sw = d.textlength(sub, font=font_sub)
d.text(((W - sw) / 2, 430), sub, font=font_sub, fill=ACCENT)

# Тонкая рамка
d.rectangle([10, 10, W - 11, H - 11], outline=GRID + (70,), width=2)

img.save("public/invite-og.png", optimize=True)
print("saved public/invite-og.png")
