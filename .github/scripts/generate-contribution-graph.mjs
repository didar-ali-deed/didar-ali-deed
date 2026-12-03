import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const USERNAME = process.env.GITHUB_USERNAME || "didar-ali-deed";
const OUTPUT_DIR = process.env.OUTPUT_DIR || "dist";
const TOKEN = process.env.GITHUB_TOKEN;
const TIME_ZONE = process.env.CONTRIBUTION_TIME_ZONE || "Asia/Karachi";

const GRAPHQL_QUERY = `
  query ($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
            }
          }
        }
      }
    }
  }
`;

const THEMES = {
  dark: {
    bg: "#0B0D12",
    cardBg: "#14171E",
    border: "#2B2F38",
    grid: "#242832",
    title: "#F8FAFC",
    muted: "#A1A1AA",
    accentPrimary: "#FF7417",
    accentSecondary: "#FFB15C",
    pillLabel: "#FF9A42",
    pillValue: "#FFFFFF",
    pointFill: "#0B0D12",
    pointStroke: "#FFB15C",
    badgeBg: "#2A180E",
    badgeText: "#FFB36B",
  },
  light: {
    bg: "#FFFFFF",
    cardBg: "#F8FAFC",
    border: "#E2E8F0",
    grid: "#E2E8F0",
    title: "#0F172A",
    muted: "#64748B",
    accentPrimary: "#F97316",
    accentSecondary: "#D97706",
    pillLabel: "#C2410C",
    pillValue: "#0F172A",
    pointFill: "#FFFFFF",
    pointStroke: "#F97316",
    badgeBg: "#FFEDD5",
    badgeText: "#C2410C",
  },
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatShortDate(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

function formatMonthYear(isoDate) {
  const [year, month] = isoDate.split("-").map(Number);
  return `${MONTHS[month - 1]} ${year}`;
}

function getDateInTimeZone(timeZone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function normalizeCalendarToLocalToday(calendar, timeZone = TIME_ZONE) {
  const weeks = (calendar.weeks || []).map((week) => ({
    ...week,
    contributionDays: [...(week.contributionDays || [])],
  }));
  const days = weeks
    .flatMap((week) => week.contributionDays)
    .sort((a, b) => a.date.localeCompare(b.date));

  const today = getDateInTimeZone(timeZone);
  let latestDate = days.at(-1)?.date;

  if (!latestDate) {
    return {
      ...calendar,
      weeks: [{ contributionDays: [{ date: today, contributionCount: 0 }] }],
    };
  }

  // GitHub's calendar can lag the user's local date around UTC midnight.
  // Add missing local calendar days as zero-count days; never alter historical counts.
  while (latestDate < today) {
    const next = new Date(`${latestDate}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const date = next.toISOString().slice(0, 10);
    const day = { date, contributionCount: 0 };

    if (next.getUTCDay() === 0 || weeks.length === 0) {
      weeks.push({ contributionDays: [day] });
    } else {
      weeks.at(-1).contributionDays.push(day);
    }

    latestDate = date;
  }

  return { ...calendar, weeks };
}

function buildSmoothPath(points) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;

  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return path;
}

export function summarizeCalendar(calendar) {
  // All date boundaries and rolling windows use the configured local timezone,
  // not the GitHub Actions runner timezone (which is UTC by default).
  const localToday = getDateInTimeZone(TIME_ZONE);
  const normalizedCalendar = normalizeCalendarToLocalToday(calendar, TIME_ZONE);
  const weeks = normalizedCalendar.weeks || [];
  const days = weeks
    .flatMap((week) => week.contributionDays || [])
    .filter((day) => day.date <= localToday)
    .sort((a, b) => a.date.localeCompare(b.date));

  const lastDay = days.find((day) => day.date === localToday) ||
    { date: localToday, contributionCount: 0 };
  const firstDay = days[0] || lastDay;
  const last7Days = days.slice(-7);
  const last30Days = days.slice(-30);

  const sumCounts = (items) =>
    items.reduce((total, item) => total + (item.contributionCount || 0), 0);

  let bestDay = lastDay;
  let activeDays = 0;
  for (const day of days) {
    if (day.contributionCount > 0) activeDays += 1;
    if (day.contributionCount > bestDay.contributionCount) {
      bestDay = day;
    }
  }

  const weeklySeries = weeks
    .map((week) => {
      const weekDays = (week.contributionDays || []).filter((day) => day.date <= localToday);
      if (weekDays.length === 0) return null;
      const total = sumCounts(weekDays);
      const startDate = weekDays[0].date;
      return { startDate, total };
    })
    .filter(Boolean);

  return {
    todayCount: lastDay.contributionCount,
    todayDate: lastDay.date,
    weekCount: sumCounts(last7Days),
    monthCount: sumCounts(last30Days),
    yearTotal: calendar.totalContributions ?? sumCounts(days),
    activeDays,
    bestDay,
    dateRange: `${formatMonthYear(firstDay.date)} – ${formatMonthYear(lastDay.date)}`,
    weeklySeries,
  };
}

export function renderContributionGraphSvg(calendar, themeName = "dark", username = USERNAME) {
  const t = THEMES[themeName] || THEMES.dark;
  const stats = summarizeCalendar(calendar);

  const width = 880;
  const height = 352;
  const padX = 32;
  const chartLeft = 58;
  const chartRight = width - 32;
  const chartTop = 174;
  const chartBottom = 306;
  const chartWidth = chartRight - chartLeft;
  const chartHeight = chartBottom - chartTop;

  const series = stats.weeklySeries.length > 0 ? stats.weeklySeries : [{ startDate: stats.todayDate, total: 0 }];
  const rawMax = Math.max(...series.map((d) => d.total), 0);
  const yMax = Math.max(4, Math.ceil(rawMax / 4) * 4);

  const points = series.map((item, idx) => {
    const ratioX = series.length === 1 ? 0.5 : idx / (series.length - 1);
    const x = chartLeft + ratioX * chartWidth;
    const clampedY = Math.max(0, Math.min(item.total, yMax));
    const y = chartBottom - (clampedY / yMax) * chartHeight;
    return { x, y, ...item };
  });

  const linePath = buildSmoothPath(points);
  const areaPath =
    points.length > 0
      ? `${linePath} L ${points.at(-1).x.toFixed(2)} ${chartBottom} L ${points[0].x.toFixed(2)} ${chartBottom} Z`
      : "";

  // Clamp Bezier overshoot visually by clipping to the chart rectangle
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => ({
    value: Math.round(yMax * fraction),
    y: chartBottom - fraction * chartHeight,
  }));

  const monthLabels = [];
  let lastMonthKey = "";
  for (const point of points) {
    const monthKey = point.startDate.slice(0, 7);
    if (monthKey !== lastMonthKey) {
      const monthIdx = Number(point.startDate.slice(5, 7)) - 1;
      if (monthLabels.length === 0 || point.x - monthLabels.at(-1).x >= 46) {
        monthLabels.push({ x: point.x, label: MONTHS[monthIdx] });
      }
      lastMonthKey = monthKey;
    }
  }

  let peakPoint = points[0];
  for (const pt of points) {
    if (pt.total >= peakPoint.total) peakPoint = pt;
  }
  const latestPoint = points.at(-1);

  const statCards = [
    { label: "TODAY", value: `${stats.todayCount}`, sub: formatShortDate(stats.todayDate) },
    { label: "LAST 7 DAYS", value: `${stats.weekCount}`, sub: "Weekly pulse" },
    { label: "LAST 30 DAYS", value: `${stats.monthCount}`, sub: "Monthly cadence" },
    {
      label: "PAST YEAR",
      value: `${stats.yearTotal}`,
      sub: `${stats.activeDays} active days · Peak ${stats.bestDay.contributionCount}`,
    },
  ];

  const gap = 12;
  const cardWidth = (width - padX * 2 - gap * (statCards.length - 1)) / statCards.length;

  const statCardsMarkup = statCards
    .map((card, i) => {
      const x = padX + i * (cardWidth + gap);
      return `
    <g transform="translate(${x.toFixed(1)}, 72)">
      <rect width="${cardWidth.toFixed(1)}" height="76" rx="12" fill="${t.cardBg}" stroke="${t.border}" stroke-width="1" />
      <rect x="0" y="0" width="${cardWidth.toFixed(1)}" height="3" rx="1.5" fill="${t.accentPrimary}" />
      <text x="14" y="23" fill="${t.pillLabel}" font-size="10" font-weight="700" letter-spacing="0.09em">${escapeXml(card.label)}</text>
      <text x="14" y="49" fill="${t.pillValue}" font-size="22" font-weight="750">${escapeXml(card.value)}</text>
      <text x="14" y="65" fill="${t.muted}" font-size="10.5">${escapeXml(card.sub)}</text>
    </g>`;
    })
    .join("");

  const gridMarkup = yTicks
    .map(
      (tick) => `
    <line x1="${chartLeft}" y1="${tick.y.toFixed(1)}" x2="${chartRight}" y2="${tick.y.toFixed(1)}" stroke="${t.grid}" stroke-width="1" stroke-dasharray="${tick.value === 0 ? "none" : "3 4"}" />
    <text x="${chartLeft - 10}" y="${(tick.y + 3.5).toFixed(1)}" text-anchor="end" fill="${t.muted}" font-size="10.5">${tick.value}</text>`,
    )
    .join("");

  const monthsMarkup = monthLabels
    .map(
      (m) => `
    <text x="${m.x.toFixed(1)}" y="${chartBottom + 20}" text-anchor="middle" fill="${t.muted}" font-size="11">${escapeXml(m.label)}</text>`,
    )
    .join("");

  const gradId = `lineGrad-${themeName}`;
  const areaGradId = `areaGrad-${themeName}`;
  const clipId = `chartClip-${themeName}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Contribution activity graph for ${escapeXml(username)}">
  <defs>
    <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${t.accentPrimary}" />
      <stop offset="100%" stop-color="${t.accentSecondary}" />
    </linearGradient>
    <linearGradient id="${areaGradId}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${t.accentPrimary}" stop-opacity="0.30" />
      <stop offset="55%" stop-color="${t.accentSecondary}" stop-opacity="0.12" />
      <stop offset="100%" stop-color="${t.accentSecondary}" stop-opacity="0.0" />
    </linearGradient>
    <clipPath id="${clipId}">
      <rect x="${chartLeft - 2}" y="${chartTop - 8}" width="${chartWidth + 4}" height="${chartHeight + 10}" />
    </clipPath>
  </defs>

  <style>
    text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
  </style>

  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="12" fill="${t.bg}" stroke="${t.border}" />

  <text x="${padX}" y="34" fill="${t.title}" font-size="18" font-weight="750" letter-spacing="-0.02em">Contribution activity</text>
  <text x="${padX}" y="53" fill="${t.muted}" font-size="11.5">@${escapeXml(username)}  /  ${escapeXml(stats.dateRange)}</text>

  <rect x="${width - padX - 116}" y="22" width="116" height="25" rx="12.5" fill="${t.badgeBg}" stroke="${t.border}" />
  <circle cx="${width - padX - 101}" cy="34.5" r="3" fill="${t.accentSecondary}" />
  <text x="${width - padX - 90}" y="38" fill="${t.badgeText}" font-size="10" font-weight="700" letter-spacing="0.04em">AUTO-UPDATED</text>

  ${statCardsMarkup}

  ${gridMarkup}
  ${monthsMarkup}

  <g clip-path="url(#${clipId})">
    <path d="${areaPath}" fill="url(#${areaGradId})" />
    <path d="${linePath}" fill="none" stroke="url(#${gradId})" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round" />
  </g>

  ${
    peakPoint && peakPoint.total > 0
      ? `<circle cx="${peakPoint.x.toFixed(2)}" cy="${peakPoint.y.toFixed(2)}" r="4.5" fill="${t.pointFill}" stroke="${t.accentPrimary}" stroke-width="2.5" />`
      : ""
  }
  ${
    latestPoint
      ? `<circle cx="${latestPoint.x.toFixed(2)}" cy="${latestPoint.y.toFixed(2)}" r="4.5" fill="${t.pointFill}" stroke="${t.pointStroke}" stroke-width="2.5" />`
      : ""
  }
</svg>
`;
}

async function fetchContributionCalendar(username, token) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "didar-ali-deed-profile-generator",
    },
    body: JSON.stringify({
      query: GRAPHQL_QUERY,
      variables: { login: username },
    }),
  });

  if (!response.ok) {
    throw new Error(`GitHub GraphQL request failed with HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(payload.errors)}`);
  }

  const calendar = payload.data?.user?.contributionsCollection?.contributionCalendar;
  if (!calendar) {
    throw new Error(`No contributionCalendar returned for user "${username}"`);
  }

  return calendar;
}

async function main() {
  if (!TOKEN) {
    throw new Error("GITHUB_TOKEN environment variable is required.");
  }

  const calendar = await fetchContributionCalendar(USERNAME, TOKEN);
  await mkdir(OUTPUT_DIR, { recursive: true });

  await Promise.all([
    writeFile(`${OUTPUT_DIR}/contribution-graph-dark.svg`, renderContributionGraphSvg(calendar, "dark", USERNAME)),
    writeFile(`${OUTPUT_DIR}/contribution-graph.svg`, renderContributionGraphSvg(calendar, "light", USERNAME)),
  ]);

  console.log(`Generated contribution graph SVGs for ${USERNAME} in ${OUTPUT_DIR}/`);
}

const isEntryPoint =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isEntryPoint && !process.env.SKIP_MAIN) {
  await main();
}
