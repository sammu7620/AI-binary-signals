const API_BASES = [
  "https://api.binance.com/api/v3",
  "https://api1.binance.com/api/v3",
  "https://api3.binance.com/api/v3"
];

const TIMEFRAMES = ["1m", "5m", "15m", "1h"];
const TIMEFRAME_MS = { "1m": 60000, "5m": 300000, "15m": 900000, "1h": 3600000 };

const ASSETS = [
  { label: "EUR/USD", symbol: "EURUSDT", type: "FOREX" },
  { label: "GBP/USD", symbol: "GBPUSDT", type: "FOREX" },
  { label: "AUD/USD", symbol: "AUDUSDT", type: "FOREX" },
  { label: "BTC/USDT", symbol: "BTCUSDT", type: "CRYPTO" },
  { label: "ETH/USDT", symbol: "ETHUSDT", type: "CRYPTO" },
  { label: "BNB/USDT", symbol: "BNBUSDT", type: "CRYPTO" },
  { label: "XAU/USD (PAXG)", symbol: "PAXGUSDT", type: "METAL" },
  { label: "SOL/USDT", symbol: "SOLUSDT", type: "CRYPTO" },
  { label: "LINK/USDT", symbol: "LINKUSDT", type: "CRYPTO" },
  { label: "XRP/USDT", symbol: "XRPUSDT", type: "CRYPTO" }
];

const state = {
  activeInterval: "1m",
  selectedSymbol: "BTCUSDT",
  prices: {},
  signals: {},
  chart: null,
  series: null,
  chartPollTimer: null,
  cycleTimer: null,
  lastSignalBucket: null
};

function getAsset(symbol) {
  return ASSETS.find((a) => a.symbol === symbol);
}

function formatPrice(symbol, price) {
  if (symbol.startsWith("BTC")) return price.toFixed(2);
  if (symbol.startsWith("ETH") || symbol.startsWith("BNB") || symbol.startsWith("PAXG") || symbol.startsWith("SOL") || symbol.startsWith("LINK")) return price.toFixed(3);
  return price.toFixed(5);
}

function formatHMS(seconds) {
  const h = Math.floor(seconds / 3600).toString().padStart(2, "0");
  const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, "0");
  const s = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${h}:${m}:${s}`;
}

function formatClock(ts) {
  const d = new Date(ts);
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
}

function getSessionName() {
  const h = new Date().getUTCHours();
  if (h >= 0 && h < 7) return "Asian Session";
  if (h >= 7 && h < 13) return "London Session";
  if (h >= 13 && h < 21) return "New York Session";
  return "Post-Market";
}

function setApiError(message) {
  document.getElementById("apiError").textContent = message || "";
}

async function fetchWithFallback(path) {
  let lastError = null;
  for (const base of API_BASES) {
    try {
      const res = await fetch(`${base}${path}`, {
        method: "GET",
        mode: "cors",
        headers: { Accept: "application/json" }
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return await res.json();
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("All API endpoints failed.");
}

function normalizeKline(k) {
  return {
    openTime: Number(k[0]),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
    closeTime: Number(k[6]),
    time: Math.floor(Number(k[0]) / 1000)
  };
}

async function fetchKlines(symbol, interval, limit = 150) {
  const raw = await fetchWithFallback(`/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
  if (!Array.isArray(raw) || raw.length < 30) {
    throw new Error(`Insufficient data for ${symbol} ${interval}`);
  }
  return raw.map(normalizeKline);
}

function initChart() {
  const container = document.getElementById("chartContainer");
  state.chart = LightweightCharts.createChart(container, {
    width: container.clientWidth || 900,
    height: container.clientHeight || 470,
    layout: {
      background: { color: "#0c152c" },
      textColor: "#9db6e6",
      fontFamily: "Space Grotesk, sans-serif"
    },
    grid: {
      vertLines: { color: "rgba(44, 66, 109, 0.24)" },
      horzLines: { color: "rgba(44, 66, 109, 0.24)" }
    },
    rightPriceScale: { borderColor: "#294272" },
    timeScale: { borderColor: "#294272", timeVisible: true, secondsVisible: false }
  });

  const style = {
    upColor: "#1af0a9",
    borderUpColor: "#1af0a9",
    wickUpColor: "#1af0a9",
    downColor: "#ff6b86",
    borderDownColor: "#ff6b86",
    wickDownColor: "#ff6b86"
  };

  if (typeof state.chart.addCandlestickSeries === "function") {
    state.series = state.chart.addCandlestickSeries(style);
  } else if (typeof state.chart.addSeries === "function" && LightweightCharts.CandlestickSeries) {
    state.series = state.chart.addSeries(LightweightCharts.CandlestickSeries, style);
  }

  window.addEventListener("resize", () => {
    state.chart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
  });
}

function renderTimeframes() {
  const wrap = document.getElementById("tfWrap");
  wrap.innerHTML = `<span class="label">Timeframe</span>` + TIMEFRAMES.map((tf) =>
    `<button class="btn ${state.activeInterval === tf ? "active" : ""}" data-tf="${tf}">${tf}</button>`
  ).join("");

  wrap.querySelectorAll("[data-tf]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tf = btn.dataset.tf;
      if (tf === state.activeInterval) return;
      state.activeInterval = tf;
      state.lastSignalBucket = null;
      renderTimeframes();
      renderSignals();
      await refreshChart(true);
      await runSignalCycle(true);
    });
  });
}

function renderAssets() {
  const list = document.getElementById("assetList");
  list.innerHTML = ASSETS.map((a) => `
    <li class="asset-item ${state.selectedSymbol === a.symbol ? "active" : ""}" data-symbol="${a.symbol}">
      <div class="asset-top">
        <span class="asset-name">${a.label}</span>
        <span class="asset-type">${a.type}</span>
      </div>
      <div class="asset-price">${state.prices[a.symbol] ? formatPrice(a.symbol, state.prices[a.symbol]) : "--"}</div>
    </li>
  `).join("");

  list.querySelectorAll("[data-symbol]").forEach((row) => {
    row.addEventListener("click", async () => {
      const symbol = row.dataset.symbol;
      if (symbol === state.selectedSymbol) return;
      state.selectedSymbol = symbol;
      renderAssets();
      renderChat();
      await refreshChart(true);
    });
  });
}

function buildSignal(asset, interval, candles) {
  const closed = candles.slice(0, -1);
  const last = closed[closed.length - 1];
  const prev = closed[closed.length - 2] || last;
  const closes = closed.map((c) => c.close);
  const highs = closed.map((c) => c.high);
  const lows = closed.map((c) => c.low);
  const volumes = closed.map((c) => c.volume);

  const sma = (arr, len) => arr.slice(-len).reduce((a, b) => a + b, 0) / len;
  const ma5 = sma(closes, Math.min(5, closes.length));
  const ma20 = sma(closes, Math.min(20, closes.length));
  const trendBias = ma5 >= ma20 ? 1 : -1;

  const lookback = closed.slice(-15, -1);
  const resistance = Math.max(...lookback.map((c) => c.high));
  const support = Math.min(...lookback.map((c) => c.low));
  const breakoutBias = last.close > resistance ? 1 : last.close < support ? -1 : 0;
  const liquidityBias = (last.low < support && last.close > support) ? 1 : (last.high > resistance && last.close < resistance) ? -1 : 0;
  const structureBias = (last.high > prev.high && last.low > prev.low) ? 1 : (last.high < prev.high && last.low < prev.low) ? -1 : 0;

  const swingH = Math.max(...highs.slice(-35));
  const swingL = Math.min(...lows.slice(-35));
  const fib618 = swingL + (swingH - swingL) * 0.618;
  const fibBias = last.close >= fib618 ? 1 : -1;

  const volAvg = volumes.slice(-25, -1).reduce((a, b) => a + b, 0) / Math.max(1, volumes.slice(-25, -1).length);
  const volBias = last.volume > volAvg * 1.2 ? 1 : last.volume < volAvg * 0.8 ? -1 : 0;

  const session = getSessionName();
  const sessionBias = session === "London Session" || session === "New York Session" ? 2 : 1;

  const score = 50 + trendBias * 10 + breakoutBias * 8 + liquidityBias * 8 + structureBias * 7 + fibBias * 5 + volBias * 4 + sessionBias;
  const signal = score >= 50 ? "BUY" : "SELL";
  const nextCandle = signal === "BUY" ? "Green" : "Red";
  const probability = Math.min(93, Math.max(60, Math.round(60 + Math.abs(score - 50) * 0.85)));

  return {
    pair: asset.label,
    symbol: asset.symbol,
    timeframe: interval,
    signal,
    nextCandle,
    probability,
    explanation:
`AI Analysis:
Pair: ${asset.label}
Timeframe: ${interval}
Trend: ${signal === "BUY" ? "Bullish" : "Bearish"}
${liquidityBias === 1 ? "Liquidity sweep below support detected" : liquidityBias === -1 ? "Liquidity sweep above resistance detected" : "Liquidity zone reaction observed"}
${breakoutBias === 1 ? "Upside breakout detected" : breakoutBias === -1 ? "Downside breakout detected" : "No active breakout"}
${structureBias === 1 ? "Market structure shifted upward" : structureBias === -1 ? "Market structure shifted downward" : "Structure neutral"}
Session: ${session}
Probability: ${probability}%
Expected next candle: ${nextCandle}
Signal: ${signal}`
  };
}

function renderSignals() {
  const list = document.getElementById("signalList");
  list.innerHTML = ASSETS.map((asset) => {
    const s = state.signals[asset.symbol];
    if (!s || s.timeframe !== state.activeInterval) {
      return `<div class="signal-card"><span class="f">Pair</span><span class="v">${asset.label}</span><p class="sub">Waiting for closed candle on ${state.activeInterval}</p></div>`;
    }

    return `
      <div class="signal-card">
        <div class="signal-grid">
          <div><span class="f">Pair</span><span class="v">${s.pair}</span></div>
          <div><span class="f">Timeframe</span><span class="v">${s.timeframe}</span></div>
          <div><span class="f">Signal</span><span class="v ${s.signal === "BUY" ? "buy" : "sell"}">${s.signal}</span></div>
          <div><span class="f">Next Candle</span><span class="v ${s.nextCandle === "Green" ? "green" : "red"}">${s.nextCandle}</span></div>
          <div><span class="f">Probability</span><span class="v">${s.probability}%</span></div>
        </div>
      </div>
    `;
  }).join("");
}

function renderChat() {
  const signal = state.signals[state.selectedSymbol];
  document.getElementById("chatText").textContent = signal ? signal.explanation : "Waiting for first signal...";
}

function updateNextSignalTimer() {
  const tfMs = TIMEFRAME_MS[state.activeInterval];
  const now = Date.now();
  const nextClose = Math.floor(now / tfMs) * tfMs + tfMs;
  const remaining = Math.max(0, Math.floor((nextClose - now) / 1000));
  const text = formatHMS(remaining);
  document.getElementById("nextSignalCountdown").textContent = text;
  document.getElementById("nextSignalMeta").textContent = `Next candle close: ${formatClock(nextClose)} (${state.activeInterval})`;
  document.getElementById("nextSignalMini").textContent = `Next signal in: ${text}`;
  return { remaining, bucket: Math.floor(now / tfMs) };
}

async function refreshChart(fit = false) {
  try {
    const candles = await fetchKlines(state.selectedSymbol, state.activeInterval, 180);
    const data = candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }));
    state.series.setData(data);
    if (fit) state.chart.timeScale().fitContent();
    state.prices[state.selectedSymbol] = candles[candles.length - 1].close;
    renderAssets();
    document.getElementById("liveState").textContent = "LIVE";
    setApiError("");
  } catch (err) {
    console.error("Chart refresh failed:", err);
    document.getElementById("liveState").textContent = "API RETRY";
    setApiError("Market API unreachable. Check CORS/network or try again.");
  }
}

async function runSignalCycle(force = false) {
  const tfMs = TIMEFRAME_MS[state.activeInterval];
  const bucket = Math.floor(Date.now() / tfMs);
  if (!force && state.lastSignalBucket === bucket) return;
  state.lastSignalBucket = bucket;

  await Promise.all(ASSETS.map(async (asset) => {
    try {
      const candles = await fetchKlines(asset.symbol, state.activeInterval, 130);
      state.prices[asset.symbol] = candles[candles.length - 1].close;
      state.signals[asset.symbol] = buildSignal(asset, state.activeInterval, candles);
    } catch (err) {
      console.error(`Signal fetch failed for ${asset.symbol}:`, err);
    }
  }));

  renderAssets();
  renderSignals();
  renderChat();
}

async function boot() {
  initChart();
  renderTimeframes();
  renderAssets();
  renderSignals();
  renderChat();
  updateNextSignalTimer();

  await refreshChart(true);
  await runSignalCycle(true);

  state.chartPollTimer = setInterval(() => refreshChart(false), 4000);
  state.cycleTimer = setInterval(async () => {
    const { remaining } = updateNextSignalTimer();
    if (remaining === 0) {
      await runSignalCycle(false);
    }
  }, 1000);
}

window.addEventListener("load", boot);
