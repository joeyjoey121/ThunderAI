import express from "express";
import fetch from "node-fetch";
import cron from "node-cron";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// ── ONE KEY — paste this in Render's Environment tab ──────────────────────
// OPENROUTER_API_KEY = your free key from openrouter.ai (free signup, no card)
const AI_KEY = process.env.OPENROUTER_API_KEY || "";
const SELF_URL = process.env.RENDER_URL || `http://localhost:${PORT}`;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ── WEATHER (Open-Meteo — zero API key needed) ────────────────────────────
async function getCoords(city) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
  const r = await fetch(url);
  const d = await r.json();
  if (!d.results?.length) throw new Error("City not found");
  return d.results[0];
}

async function getWeather(city) {
  const loc = await getCoords(city);
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m,precipitation,visibility&hourly=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&forecast_days=5&timezone=auto`;
  const r = await fetch(url);
  const d = await r.json();
  return { location: loc, current: d.current, daily: d.daily, hourly: d.hourly };
}

function wmoDescription(code) {
  const map = {
    0:"Clear sky",1:"Mainly clear",2:"Partly cloudy",3:"Overcast",
    45:"Fog",48:"Rime fog",51:"Light drizzle",53:"Moderate drizzle",55:"Dense drizzle",
    61:"Slight rain",63:"Moderate rain",65:"Heavy rain",
    71:"Slight snow",73:"Moderate snow",75:"Heavy snow",77:"Snow grains",
    80:"Slight showers",81:"Moderate showers",82:"Violent showers",
    85:"Slight snow showers",86:"Heavy snow showers",
    95:"Thunderstorm",96:"Thunderstorm w/ hail",99:"Thunderstorm w/ heavy hail"
  };
  return map[code] || "Unknown";
}

app.get("/api/weather", async (req, res) => {
  const city = req.query.city || "New York";
  try {
    const { location, current, daily } = await getWeather(city);
    const forecast = daily.time.map((date, i) => ({
      date,
      high: Math.round(daily.temperature_2m_max[i]),
      low: Math.round(daily.temperature_2m_min[i]),
      condition: wmoDescription(daily.weather_code[i]),
      precip: daily.precipitation_sum[i],
    }));
    res.json({
      city: location.name,
      country: location.country,
      region: location.admin1,
      temp: Math.round(current.temperature_2m),
      feels_like: Math.round(current.apparent_temperature),
      condition: wmoDescription(current.weather_code),
      humidity: current.relative_humidity_2m,
      wind: Math.round(current.wind_speed_10m),
      precip: current.precipitation,
      forecast,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── SEARCH (DuckDuckGo Instant Answer — zero API key needed) ──────────────
app.get("/api/search", async (req, res) => {
  const q = req.query.q;
  if (!q) return res.status(400).json({ error: "Missing query" });

  // Block inappropriate queries server-side
  const blocked = ["porn","sex","nude","naked","xxx","gore","violence","kill","drug","weapon"];
  if (blocked.some(w => q.toLowerCase().includes(w))) {
    return res.status(403).json({ error: "That search isn't allowed." });
  }

  try {
    // DuckDuckGo Instant Answer API (no key, no rate limit issues for low volume)
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`;
    const r = await fetch(url, { headers: { "User-Agent": "ThunderAI/1.0" } });
    const d = await r.json();

    const results = [];
    if (d.AbstractText) results.push({ title: d.Heading, snippet: d.AbstractText, source: d.AbstractURL });
    if (d.RelatedTopics) {
      d.RelatedTopics.slice(0, 5).forEach(t => {
        if (t.Text) results.push({ title: t.Text.split(" - ")[0], snippet: t.Text, source: t.FirstURL });
      });
    }
    res.json({ query: q, results, answer: d.Answer || d.AbstractText || null });
  } catch (err) {
    res.status(500).json({ error: "Search failed" });
  }
});

// ── AI CHAT (OpenRouter — free Llama/DeepSeek/Gemini models) ─────────────
app.post("/api/chat", async (req, res) => {
  const { messages, weatherContext, searchContext } = req.body;
  if (!messages) return res.status(400).json({ error: "No messages" });

  if (!AI_KEY) {
    return res.status(500).json({
      error: "No OPENROUTER_API_KEY set. Add it in Render → Environment → OPENROUTER_API_KEY"
    });
  }

  const system = `You are ThunderAI, a powerful AI assistant built for Weather Co Development's WC Hub. You are an expert in meteorology, weather forecasting, and general knowledge. You are sharp, helpful, and direct.

${weatherContext ? `LIVE WEATHER DATA:\n${weatherContext}` : ""}
${searchContext ? `SEARCH RESULTS:\n${searchContext}` : ""}

Rules:
- Answer weather questions with meteorological depth and accuracy
- Use the live weather data above when answering about current/forecast conditions
- Use search results when relevant to augment your answers
- Never provide inappropriate, adult, violent, or illegal content
- Be concise but thorough. You are WC Hub's most powerful tool.`;

  try {
    const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${AI_KEY}`,
        "HTTP-Referer": SELF_URL,
        "X-Title": "ThunderAI - WC Hub",
      },
      body: JSON.stringify({
        model: "meta-llama/llama-3.3-70b-instruct:free",
        messages: [{ role: "system", content: system }, ...messages],
        max_tokens: 1024,
        temperature: 0.7,
      }),
    });
    const data = await r.json();
    if (!r.ok) return res.status(500).json({ error: data.error?.message || "AI error" });
    res.json({ reply: data.choices[0].message.content });
  } catch (err) {
    res.status(500).json({ error: "AI request failed" });
  }
});

// ── PING ──────────────────────────────────────────────────────────────────
app.get("/ping", (req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

// ── KEEP-ALIVE CRON (every 14 min — prevents Render free tier sleep) ──────
cron.schedule("*/14 * * * *", async () => {
  try {
    await fetch(`${SELF_URL}/ping`);
    console.log(`[ThunderAI] keep-alive ping ✓`);
  } catch (e) {
    console.warn(`[ThunderAI] keep-alive failed: ${e.message}`);
  }
});

app.listen(PORT, () => {
  console.log(`⚡ ThunderAI running on port ${PORT}`);
  console.log(`   AI key: ${AI_KEY ? "✓ set" : "✗ MISSING — add OPENROUTER_API_KEY in Render"}`);
  console.log(`   Keep-alive → ${SELF_URL}`);
});
