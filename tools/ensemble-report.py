#!/usr/bin/env python3
"""Create a local, searchable PDF from a de-identified Copse run. Requires pycairo."""
import argparse
import json
import math
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import cairo

W, H, L, R, B = 595, 842, 43, 552, 773
INK, MUTED, LINE, PAPER = "142738", "536471", "CDD7D7", "FBFCF9"
TEAL, CORAL, AMBER, BLUE = "00766D", "B43F27", "8A5A08", "3055A1"
CYAN, ORANGE, WHITE = "77E7D1", "FF9877", "FFFFFF"
STATES = {
    "pass": ("Пройдено", TEAL), "fail": ("Сбой", CORAL),
    "partial": ("Частично", AMBER), "blocked": ("Недоступно", BLUE),
    "unknown": ("Нет данных", MUTED),
}
MISSING = "—"


def dt(value):
    if not value:
        return None
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if not stamp.tzinfo:
        raise ValueError(f"Укажите часовой пояс для {value}")
    return stamp


def count(value):
    if value is None:
        return MISSING
    if not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(f"Ожидается неотрицательное число, получено {value!r}")
    return f"{value:,}".replace(",", " ").replace(".", ",")


def elapsed(sec):
    sec = round(sec)
    if sec < 0:
        raise ValueError("Конец интервала раньше его начала")
    minutes, seconds = divmod(sec, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours} ч {minutes:02} мин"
    return f"{minutes} мин {seconds:02} с" if minutes else f"{seconds} с"


def length(t0, t1):
    return elapsed(t1.timestamp() - t0.timestamp()) if t0 and t1 else MISSING


def observed(periods):
    """Count distinct concurrent participants, merging overlapping turns within each."""
    changes = []
    seconds = 0
    for spans, exact in periods:
        if not exact:
            continue
        last = None
        for start, end in sorted(spans):
            start = max(last, start) if last else start
            if end <= start:
                continue
            seconds += (end - start).total_seconds()
            changes.extend([(start, 1), (end, -1)])
            last = end
    peak = active = 0
    for _, change in sorted(changes):
        active += change
        peak = max(active, peak)
    return peak, seconds


def timing(person):
    periods = []
    for a, b in person.get("intervals") or []:
        a, b = dt(a), dt(b)
        if not (a and b) or a > b:
            raise ValueError("Проверьте интервалы ходов участника")
        periods.append((a, b))
    if periods:
        complete = (person.get("intervalsComplete") is not False
                    and not person.get("historyIncomplete")
                    and ("end" not in person or bool(person["end"]))
                    and person.get("status") != "В работе"
                    and person.get("turns", len(periods)) == len(periods))
        return periods, complete
    a, b = dt(person.get("start")), dt(person.get("end"))
    if a and b and a > b:
        raise ValueError("Конец участия раньше его начала")
    return ([(a, b)] if a and b else []), False


def load_metrics(folder, start, end):
    cfg = json.loads((folder / "config.json").read_text(encoding="utf-8"))
    step = cfg["interval"]
    if not isinstance(step, int) or step <= 0:
        raise ValueError("Неверный интервал измерений")
    rows = {}
    skipped = 0
    with (folder / "samples.jsonl").open("rb") as src:
        for line in src:
            try:
                r = json.loads(line)
                t, slot = r["utc_s"], r["slot"]
                if not math.isfinite(t) or not isinstance(slot, int) or slot < 0:
                    raise ValueError
            except (KeyError, TypeError, ValueError, UnicodeDecodeError):
                skipped += 1
                continue
            if ((start is None or start.timestamp() <= t) and
                    (end is None or t <= end.timestamp()) and cfg["start"] <= t < cfg["end"]):
                rows[slot] = r
    return step, [rows[i] for i in sorted(rows)], skipped


class Book:
    def __init__(self, pdf, data):
        self.d, self.pdf, self.c = data, pdf, cairo.Context(pdf)
        self.title = data.get("title") or "Первый запуск Ensemble"
        pdf.set_metadata(cairo.PDF_METADATA_TITLE, self.title)
        self.i, self.y, self.heading = 0, 0, ""
        self.people = data.get("participants") or []
        if data.get("toolKind") == "command_execution":
            self.d["toolLabel"] = "Записи команд"
        self.checks = data.get("checks") or []
        self.a, self.b = dt(data.get("start")), dt(data.get("end"))
        self.periods = [timing(p) for p in self.people]
        dates = [t for spans, _ in self.periods for pair in spans for t in pair]
        dates += [dt(e.get("at")) for e in data.get("events") or [] if e.get("at")]
        dates += [t for t in (self.a, self.b) if t]
        self.zone = (self.a or min(dates)).tzinfo if dates else None
        self.dates = sorted(t.astimezone(self.zone) for t in dates)

    def color(self, s):
        self.c.set_source_rgb(*(n / 255 for n in bytes.fromhex(s)))

    def box(self, x, y, w, h, color):
        self.color(color)
        self.c.rectangle(x, y, w, h)
        self.c.fill()

    def text(self, x, y, s, size=10.5, color=INK, bold=False, maxw=0, right=False):
        s = " ".join(str(s).split())
        self.c.select_font_face("Noto Sans", 0, int(bold))
        self.c.set_font_size(size)
        width = self.c.text_extents(s).x_advance
        if x is None:
            return width
        if maxw and width > maxw:
            self.c.set_font_size(size * maxw / width)
            width = maxw
        self.color(color)
        self.c.move_to(x - width if right else x, y)
        self.c.show_text(s)

    def wrap(self, s, w, size=10.5, bold=False):
        words, lines, line = str(s).split(), [], ""
        for word in words:
            if self.text(None, 0, (line + " " + word).strip(), size, bold=bold) > w and line:
                lines.append(line)
                line = ""
            while self.text(None, 0, word, size, bold=bold) > w:
                n = max(1, int(len(word) * w / self.text(None, 0, word, size, bold=bold)))
                lines.append(word[:n])
                word = word[n:]
            line = (line + " " + word).strip()
        return lines + ([line] if line else [])

    def new(self, heading):
        if self.i:
            self.c.show_page()
        self.i += 1
        self.heading = heading
        self.box(0, 0, W, H, PAPER)
        self.box(L, B + 16, R - L, 0.7, LINE)
        self.text(L, B + 35, "COPSE   /   ENSEMBLE", 8.5, TEAL, True)
        self.text(R, B + 35, f"{self.i:02}", 9, INK, True, right=True)
        if heading:
            self.box(L, 37, 20, 5, TEAL)
            self.text(L + 29, 43, "РАЗБОР ЗАПУСКА", 8.5, TEAL, True)
            self.text(R, 43, self.d.get("version") or "Версия не указана", 9, MUTED, maxw=320, right=True)
            self.text(L, 90, heading, 27, bold=True, maxw=R-L)
        self.y = 118

    def fit(self, h):
        if self.y + h > B:
            self.new(self.heading or "Сводка")

    def para(self, s, x=L, w=R-L, size=10.5, color=INK, bold=False, gap=9):
        lines = self.wrap(s, w, size, bold)
        lead = size * 1.48
        if len(lines) * lead <= 280:
            self.fit(len(lines) * lead)
        for line in lines:
            self.fit(lead)
            self.text(x, self.y + size, line, size, color, bold, w)
            self.y += lead
        self.y += gap

    def section(self, title, reserve=65):
        self.fit(41 + reserve)
        self.text(L, self.y + 21, title, 16, bold=True, maxw=R-L)
        self.y += 37

    def cover(self):
        self.new("")
        self.box(0, 0, W, 280, INK)
        self.text(L, 49, "COPSE    /    ENSEMBLE", 10, CYAN, True)
        self.text(R, 49, self.d.get("status") or "Статус не указан", 10, WHITE, True, 295, True)
        # Decorative cover lines; all measured time series appear on the following pages.
        for j in range(16):
            self.color(CYAN if j < 10 else ORANGE)
            self.c.set_line_width(0.8)
            self.c.move_to(-10, 206 + j * 4)
            self.c.curve_to(150, 193 + j * 6, 210, 290 - j * 5, 365, 230 - j * 2)
            self.c.curve_to(480, 192 - j, 460, 284 - j * 5, W + 10, 257 - j * 5)
            self.c.stroke()
        rows = self.wrap(self.title, R-L, 34, True)
        if len(rows) > 2:
            rows = self.wrap(self.title, R-L, 26, True)
        if len(rows) > 2:
            rows = [rows[0], " ".join(rows[1:])]
        for j, row in enumerate(rows):
            self.text(L, 107 + j * 39, row, 34, WHITE, True, R-L)
        self.text(L, 175, self.d.get("subtitle") or "Отчёт по доступным данным", 12, CYAN, maxw=R-L)
        self.text(L, 313, self.a.strftime("%d.%m.%Y   %H:%M:%S  %z") if self.a else "Время старта неизвестно", 9, MUTED)
        self.text(R, 313, self.d.get("version") or "Версия не указана", 9, MUTED, maxw=303, right=True)
        self.y = 344
        self.para(self.d.get("summary") or "Итог пока не зафиксирован.", size=14, bold=True, gap=23)
        m = self.d.get("metrics") or {}
        cells = [
            ("Длительность", length(self.a, self.b)), ("Участники", count(len(self.people) or None)),
            ("Сообщения", count(m.get("messages"))), (self.d.get("toolLabel") or "Вызовы инструментов", count(m.get("tools"))),
            ("Коммиты", count(m.get("commits"))), ("Изменённые файлы", count(m.get("files"))),
        ]
        self.fit(161)
        for i, (label, value) in enumerate(cells):
            x, y = L + i % 3 * 174, self.y + (i // 3) * 69
            self.box(x, y, 161, 1, LINE)
            self.text(x, y + 30, value, 21, TEAL if value != MISSING else MUTED, True, 160)
            self.text(x, y + 48, label, 9.2, MUTED)
        self.y += 136
        self.para("Прочерк означает, что данных нет. Нули приведены только там, где они зафиксированы.", size=9, color=MUTED)
        if m.get("tokens") is not None or m.get("cost_usd") is not None:
            self.para(f"Токены    {count(m.get('tokens'))}          Оценка стоимости, USD    {count(m.get('cost_usd'))}", size=10, color=MUTED)
        if self.checks:
            stats = Counter(t.get("status") for t in self.checks)
            self.section("Результаты проверок", 60)
            x = L
            for key, (label, color) in STATES.items():
                if stats[key]:
                    w = (R-L)*stats[key]/len(self.checks)
                    self.box(x, self.y, w, 11, color)
                    x += w
            self.y += 18
            self.para("     •     ".join(f"{label} {stats[key]}" for key,(label,_) in STATES.items() if stats[key]), size=10, bold=True)
        if self.d.get("issues"):
            self.para(f"Проблемы, описанные в отчёте    {len(self.d['issues'])}", size=10, color=MUTED)

    def clock(self, t):
        return t.astimezone(self.zone).strftime("%d.%m %H:%M:%S" if self.dates[0].date()!=self.dates[-1].date() else "%H:%M:%S") if t else MISSING

    def team(self):
        events = [e for e in self.d.get("events") or [] if e.get("text")]
        if not self.people and not events:
            return
        self.new("Команда и ход работы")
        if self.dates:
            z = self.dates[0].strftime("%z")
            self.para(f"Часовой пояс шкалы и событий    UTC{z[:3]}:{z[3:]}", size=9.5, color=MUTED)
        if any(spans for spans, _ in self.periods):
            start, end = self.dates[0], self.dates[-1]
            span = max((end-start).total_seconds(), 0.001)
            def pos(t):
                return 194 + (R-194)*(t-start).total_seconds()/span
            for i, (p, (pairs, exact)) in enumerate(zip(self.people, self.periods)):
                if not i or self.y + 40 > B:
                    self.fit(86)
                    self.text(194, self.y+14, self.clock(start), 9, MUTED)
                    self.text(R, self.y+14, self.clock(end), 9, MUTED, right=True)
                    self.y += 26
                self.text(L, self.y+12, p.get("name") or MISSING, 10, INK, True, 144)
                self.box(194, self.y+8, R-194, 0.8, LINE)
                for a, b in pairs:
                    self.box(min(pos(a),R-2), self.y+4, max(2,pos(b)-pos(a)), 9, TEAL if exact else "AABACA")
                if not pairs:
                    self.text(194,self.y+8,MISSING,10.5,MUTED)
                self.y += 22
            self.para("Зелёным показаны завершённые ходы при полной записи. Серым отмечены неполные данные или периоды участия с возможными паузами.", color=MUTED, size=9)
            covered = sum(exact for _, exact in self.periods)
            if covered == len(self.people) and not self.d.get("historyIncomplete") and self.b:
                peak, seconds = observed(self.periods)
                note = (f"Максимум одновременно в работе — {peak}. "
                        f"Сумма длительностей ходов с ожиданиями — {elapsed(seconds)}.")
            else:
                note = "Есть незавершённые ходы или пробелы в записи. Итоговый пик и сумма длительностей неизвестны."
            self.para(f"Полные интервалы у {covered} из {len(self.people)}. {note}",size=10, color=TEAL, bold=True)
        if self.people:
            self.section("Участники")
            for i, p in enumerate(self.people):
                if not i or self.y + 50 > B:
                    self.fit(76)
                    for x,s in ((L,"Имя и роль"),(250,"Результат"),(374,"Ходы"),(425,"Команды" if self.d.get("toolLabel") else "Вызовы"),(483,"Отпр. / получ.")):
                        self.text(x,self.y+9,s,8.6,MUTED,True)
                    self.y += 19
                self.box(L,self.y,R-L,.6,LINE)
                self.text(L,self.y+16,p.get("name") or MISSING,10.5,INK,True,195)
                self.text(L,self.y+32," · ".join(filter(None,[p.get("role"),p.get("model")])) or MISSING,8.7,MUTED,maxw=195)
                self.text(250,self.y+17,p.get("status") or MISSING,9.3,INK,maxw=114)
                for x,k in ((374,"turns"),(425,"tools")):
                    self.text(x,self.y+17,count(p.get(k)),9.5,maxw=47)
                self.text(483,self.y+17,f"{count(p.get('sent'))} / {count(p.get('received'))}",9.5,maxw=68)
                self.y += 39
            self.y += 6
        if events:
            self.section("Хронология")
            for e in sorted(events,key=lambda e: dt(e.get("at")).timestamp() if e.get("at") else math.inf):
                label = e["text"]
                self.fit(min(278,len(self.wrap(label,R-150))*16)+8)
                self.text(L,self.y+10.5,self.clock(dt(e.get("at"))),9.5,TEAL,True,96)
                self.para(label,150,R-150,gap=10)

    def traffic(self):
        records = self.d.get("traffic")
        if records is None:
            records = [e for e in self.d.get("events") or [] if not e.get("text")]
        if not records:
            return
        pairs = Counter((str(e["from"]),str(e["to"])) for e in records if e.get("from") and e.get("to"))
        names = sorted({name for pair in pairs for name in pair})
        self.new("Кто с кем общался")
        self.para(f"Сообщений с известными участниками — {count(pairs.total())}. Направлений — {count(len(pairs))}. Содержимое сообщений не используется.")
        if len(records) > pairs.total():
            self.para(f"Без указания отправителя или получателя — {count(len(records)-pairs.total())}.",color=AMBER)
        if 1 < len(names) <= 10:
            self.para("В каждой строке указан отправитель. Номера столбцов соответствуют получателям из того же списка. Чем темнее ячейка, тем больше сообщений.",size=9,color=MUTED)
            left = L+143
            width = (R-left)/len(names)
            for j in range(len(names)):
                self.text(left + width*(j+.5)-4, self.y+11, str(j+1), 10, MUTED, True)
            self.y += 17
            peak = max(pairs.values())
            for i, name in enumerate(names,1):
                self.text(L,self.y+19,f"{i}. {name}",10,INK,True,135)
                for j,other in enumerate(names):
                    n = pairs[name,other]
                    shade = TEAL if n > peak/2 else "B6E4DA" if n else "E9EEEC"
                    self.box(left+width*j,self.y,width-2,28,shade)
                    label = count(n) if n else MISSING
                    x = left+width*(j+.5)-1-min(width-6,self.text(None,0,label,10,bold=True))/2
                    self.text(x,self.y+18,label,10,WHITE if shade == TEAL else INK,True,width-6)
                self.y += 30
            self.para("Прочерк означает, что в выгрузке нет таких записей.",size=9,color=MUTED)
        self.section("Самые частые направления")
        limit = 8 if len(names) <= 10 else 18
        for (sender,target),n in pairs.most_common(limit):
            self.text(L,self.y+12,sender,10,INK,True,180)
            self.text(L+190,self.y+12,"кому",9,MUTED)
            self.text(L+236,self.y+12,target,10,INK,False,180)
            self.text(R,self.y+12,count(n),10,TEAL,True,64,True)
            self.y += 21

    def host(self, folder):
        step, rows, skipped = load_metrics(folder, self.a, self.b)
        self.new("Нагрузка всего компьютера")
        self.para("Показатели включают другие программы. Определить вклад отдельных агентов по этим замерам нельзя.", color=MUTED)
        if skipped:
            self.para(f"Повреждённых или незавершённых строк в журнале — {skipped}. Их пропустили.", color=AMBER)
        if not rows:
            self.para("В выбранном интервале нет подходящих замеров.", color=AMBER, bold=True)
            return
        gaps = rows[-1]["slot"] - rows[0]["slot"] + 1 - len(rows)
        self.para(f"Замеров — {count(len(rows))}. Шаг — {step} с. Пропущено между первым и последним замером — {count(gaps)}.", bold=True)
        lo = self.a.timestamp() if self.a else rows[0]["utc_s"]
        hi = self.b.timestamp() if self.b else rows[-1]["utc_s"]
        zone = self.zone or timezone.utc
        stamp = lambda x: datetime.fromtimestamp(x, zone).strftime("%d.%m %H:%M:%S %z")
        self.para(f"В журнале от {stamp(rows[0]['utc_s'])} до {stamp(rows[-1]['utc_s'])}. Пустые участки показывают отсутствие данных.", size=9, color=MUTED)
        for key, title, unit, color in [
            ("cpu_pct", "Процессор", "%", TEAL),
            ("ram_mib", "Занятая память", "МиБ", BLUE),
            ("gpu_max_pct", "Загрузка GPU", "%", AMBER),
        ]:
            self.fit(154)
            self.text(L, self.y+15, title, 13, INK, True)
            points = [(r["slot"], r["utc_s"], r.get(key)) for r in rows]
            points = [(i,t,v) for i,t,v in points if isinstance(v,(int,float)) and math.isfinite(v)
                      and v >= 0 and (unit != "%" or v <= 100)]
            if not points:
                self.y += 25
                self.para("Данных нет. Загрузка неизвестна.", color=MUTED)
                continue
            peak = max(v for _,_,v in points)
            top = 100 if unit == "%" else max(1, math.ceil(peak / 1024) * 1024)
            self.text(R, self.y+15, f"Пик {count(peak)} {unit}   ·   Замеров {count(len(points))}", 10, color, True, R-L-170, True)
            left, bottom = L+48, self.y+105
            for y, value in [(bottom-76,top),(bottom-38,top//2),(bottom,0)]:
                self.box(left,y,R-left,.6,LINE)
                self.text(left-8,y+3,count(value),8,MUTED,maxw=39,right=True)
            self.text(left,bottom+15,stamp(lo),8,MUTED)
            self.text(R,bottom+15,stamp(hi),8,MUTED,right=True)
            self.color(color)
            self.c.set_line_width(1.4)
            prev = None
            for i,t,v in points:
                x = left + (R-left)*(t-lo)/max(hi-lo, .001)
                y = bottom-76*v/top
                if prev and i == prev[0]+1 and 0 < t-prev[1] <= 1.5*step:
                    self.c.move_to(prev[2], prev[3])
                    self.c.line_to(x,y)
                    self.c.stroke()
                self.box(x-1,y-1,2,2,color)
                prev = i,t,x,y
            self.y = bottom+25
            if key == "gpu_max_pct":
                idle = sum(v == 0 for _,_,v in points)
                self.para(f"Показана самая загруженная видеокарта в каждой точке. Нулевая загрузка всех GPU в {idle} из {len(points)} замеров ({count(round(100*idle/len(points),1))} %).", size=9, color=MUTED)
            self.y += 10

    def findings(self):
        if self.checks:
            self.new("Что удалось проверить")
            for t in self.checks:
                label, color = STATES[t["status"]]
                ev = t.get("evidence") or "Подробности отсутствуют."
                self.fit(min(380, 40 + len(self.wrap(ev,R-156))*16 + len(self.wrap(t["name"],R-156,12,True))*18))
                self.box(L,self.y,R-L,.65,LINE)
                self.y += 12
                self.box(L,self.y+4,6,6,color)
                self.text(L+13,self.y+11,label,9.6,color,True,94)
                self.para(t["name"],156,R-156,12,INK,True,5)
                self.para(ev,156,R-156,10.5,MUTED,gap=17)
        issues = self.d.get("issues") or []
        rec = self.d.get("recommendations") or []
        if issues or rec or not self.checks:
            self.new("Проблемы и следующие шаги" if issues else "Следующие шаги")
            for i,t in enumerate(issues,1):
                self.fit(110)
                self.text(L,self.y+13,f"{i:02}",12,CORAL,True)
                self.para(t["title"],L+36,R-L-36,13,INK,True,6)
                if t.get("detail"):
                    self.para(t["detail"],L+36,R-L-36,gap=6)
                if t.get("action"):
                    self.para(t["action"],L+36,R-L-36,10.5,TEAL,True,7)
                self.y += 9
            if rec and issues:
                self.section("Что проверить дальше")
            for i,s in enumerate(rec,1):
                self.fit(min(280,len(self.wrap(s,R-L-36))*16)+6)
                self.text(L,self.y+10.5,f"{i:02}",10,TEAL,True)
                self.para(s,L+36,R-L-36,gap=10)
        self.section("Границы выводов")
        for s in self.d.get("notes") or []:
            self.para(s, color=MUTED, size=10)
        if not self.people:
            self.para("Данные об участниках не переданы. Состав команды и параллельность работы оценить нельзя.",color=MUTED,size=10)
        if not self.checks:
            self.para("Нет результатов проверок. Делать вывод о готовности результата рано.",color=MUTED,size=10)
        self.para("Отчёт основан на переданной сводке. Для сравнения с одним агентом нужны одинаковая задача, исходная версия и критерии приёмки.",color=MUTED,size=10)

    def render(self, metrics=None):
        for t in self.checks:
            if t.get("status") is None:
                t["status"] = "unknown"
            if t["status"] not in STATES:
                raise ValueError(f"Неизвестный статус проверки {t['status']}")
        self.cover()
        self.team()
        self.traffic()
        if metrics:
            self.host(metrics)
        self.findings()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("input", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--metrics", type=Path, help="Каталог с config.json и samples.jsonl")
    args = cli.parse_args()
    if args.input.resolve() == args.output.resolve() or args.output.suffix.lower() != ".pdf":
        cli.error("Укажите отдельный файл с расширением .pdf")
    data = json.loads(args.input.read_text(encoding="utf-8"))
    with cairo.PDFSurface(str(args.output), W, H) as pdf:
        Book(pdf, data).render(args.metrics)
