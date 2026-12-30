export type RestOutcome = "success" | "incomplete";

export type RestEvent = {
  at: string;
  outcome: RestOutcome;
  delaySecs: number;
};

export type DailyRestStats = {
  date: string;
  successCount: number;
  incompleteCount: number;
  delayTotalSecs: number;
  events?: RestEvent[];
};

const DAY_START_MIN = 8 * 60;
const DAY_END_MIN = 22 * 60;

function formatDelay(secs: number): string {
  const total = Math.max(0, Math.floor(secs));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}小时${minutes}分`;
  if (minutes > 0) return `${minutes}分${seconds}秒`;
  return `${seconds}秒`;
}

function parseEventMinutes(at: string): number | null {
  const m = at.match(/T(\d{2}):(\d{2})/) || at.match(/\s(\d{2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function eventTimeLabel(at: string): string {
  if (at.includes("T")) return at.split("T")[1]?.slice(0, 5) || "--:--";
  return at.slice(11, 16) || "--:--";
}

function expectedRests(workMinutes: number): number {
  const now = new Date();
  const dayStart = new Date(now);
  dayStart.setHours(8, 0, 0, 0);
  const dayEnd = new Date(now);
  dayEnd.setHours(22, 0, 0, 0);
  const from = Math.max(dayStart.getTime(), Math.min(now.getTime(), dayEnd.getTime()));
  const elapsedMin = Math.max(0, (from - dayStart.getTime()) / 60000);
  const wm = Math.max(1, workMinutes);
  return Math.max(0, Math.floor(elapsedMin / wm));
}

function markLeftPct(minutes: number): number {
  const clamped = Math.min(DAY_END_MIN, Math.max(DAY_START_MIN, minutes));
  return ((clamped - DAY_START_MIN) / (DAY_END_MIN - DAY_START_MIN)) * 100;
}

export function renderTodayPanel(
  root: HTMLElement,
  stats: DailyRestStats,
  workMinutes: number,
): void {
  const events = stats.events ?? [];
  const reminderCount = stats.successCount + stats.incompleteCount;
  const expected = expectedRests(workMinutes);
  const successPct =
    reminderCount === 0 ? 0 : Math.round((stats.successCount / reminderCount) * 100);

  const marks = events
    .map((e) => {
      const min = parseEventMinutes(e.at);
      if (min == null) return "";
      const tone = e.outcome === "success" ? "ok" : "warn";
      const label = e.outcome === "success" ? "成功" : "未完成";
      const time = eventTimeLabel(e.at);
      return `<span class="day-mark ${tone}" style="left:${markLeftPct(min)}%" title="${time} ${label}，拖延 ${formatDelay(e.delaySecs)}"></span>`;
    })
    .join("");

  const listHtml =
    events.length === 0
      ? `<p class="empty">今天还没有休息记录</p>`
      : `<ul class="event-list">${events
          .slice()
          .reverse()
          .map((e) => {
            const label = e.outcome === "success" ? "成功" : "未完成";
            const tone = e.outcome === "success" ? "ok" : "warn";
            return `<li class="${tone}">
              <span class="t">${eventTimeLabel(e.at)}</span>
              <span class="o">${label}</span>
              <span class="d">拖延 ${formatDelay(e.delaySecs)}</span>
            </li>`;
          })
          .join("")}</ul>`;

  root.innerHTML = `
    <div class="kpi-row">
      <div class="kpi"><span class="k">成功</span><span class="v">${stats.successCount}</span></div>
      <div class="kpi"><span class="k">未完成</span><span class="v">${stats.incompleteCount}</span></div>
      <div class="kpi"><span class="k">累计拖延</span><span class="v">${formatDelay(stats.delayTotalSecs)}</span></div>
    </div>
    <div class="ratio-card">
      <div class="ratio-head">
        <span>今日完成率</span>
        <strong>${reminderCount === 0 ? "—" : `${successPct}%`}</strong>
      </div>
      <div class="ratio-bar" role="img" aria-label="今日完成率 ${successPct}%">
        <i style="width:${successPct}%"></i>
      </div>
      <p class="hint-line">提醒 ${reminderCount} 次。按当前工作时长，到现在大约该休息 ${expected} 次</p>
    </div>
    <h2 class="section-title">今天几点休息了</h2>
    <div class="day-track" role="img" aria-label="今日休息时刻，从 08:00 到 22:00">
      <div class="day-track-line"></div>
      ${marks || `<span class="day-empty">还没有记录</span>`}
      <div class="day-track-scale">
        <span>08:00</span>
        <span>15:00</span>
        <span>22:00</span>
      </div>
    </div>
    <div class="legend">
      <span><i class="dot ok"></i>成功</span>
      <span><i class="dot warn"></i>未完成</span>
    </div>
    <h2 class="section-title">记录</h2>
    ${listHtml}
  `;
}
