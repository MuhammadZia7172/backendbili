// endpoint const res = await axios.get("http://localhost:5000/api/video"

const express = require("express");
const axios = require("axios");
const cors = require("cors");

const app = express();
const PORT = 5000;

app.use(cors());

// 🔹 Extract BV_ID
function extractBvid(url) {
  const match = url.match(/BV[0-9A-Za-z]+/);
  return match ? match[0] : null;
}

// 🔹 API Route
app.get("/api/video", async (req, res) => {
  try {
    const { url } = req.query;
    if (!url) return res.status(400).json({ error: "Missing URL" });

    const bvid = extractBvid(url);
    if (!bvid) return res.status(400).json({ error: "Invalid Bilibili URL" });

    // 1. Metadata request
    const metaRes = await axios.get(
      `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Referer: "https://www.bilibili.com/",
        },
      }
    );

    const meta = metaRes.data.data;
    if (!meta) return res.status(404).json({ error: "Video not found" });

    // 2. PlayURL request (needs headers too!)
    const cid = meta.cid;
    const playRes = await axios.get(
      `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=80&fnval=16`,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Referer: "https://www.bilibili.com/",
        },
      }
    );

    const play = playRes.data.data;

    // Separate video/audio streams
    let videoStreams = [];
    let audioStreams = [];

    if (play.durl) {
      videoStreams = play.durl.map((v) => ({
        url: v.url,
        quality: "MP4 Direct",
      }));
    } else if (play.dash) {
      videoStreams = play.dash.video.map((v) => ({
        url: v.baseUrl,
        quality: `${v.height}p Video`,
      }));
      audioStreams = play.dash.audio.map((a, i) => ({
        url: a.baseUrl,
        quality: `Audio ${i + 1}`,
      }));
    }

    res.json({
      title: meta.title,
      cover: meta.pic
        ? meta.pic.startsWith("http")
          ? meta.pic.replace(/^http:/, "https:")
          : "https:" + meta.pic
        : null,
      desc: meta.desc,
      author: meta.owner?.name,
      videoStreams,
      audioStreams,
    });
  } catch (err) {
    console.error("❌ Backend error:", err.message);
    res.status(500).json({ error: "Failed to fetch video info" });
  }
});

app.listen(PORT, () => {
  console.log(`✅ Backend running on http://localhost:${PORT}`);
});
