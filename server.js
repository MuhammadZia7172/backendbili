const express = require("express");
const cors = require("cors");
const fs = require("fs");
const axios = require("axios");
const { exec } = require("child_process");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(cors());
app.use(express.json());

const DOWNLOAD_DIR = path.join(__dirname, "Downloads");
if (!fs.existsSync(DOWNLOAD_DIR)) fs.mkdirSync(DOWNLOAD_DIR);

// Load cookies from file if needed
const loadCookies = (filePath) => {
  try {
    const data = fs.readFileSync(filePath, "utf-8");
    return data.split("\n").map(line => line.trim()).filter(Boolean).join("; ");
  } catch {
    return "";
  }
};
const cookies = loadCookies("./cookies.txt");
axios.defaults.headers = { referer: "https://www.bilibili.tv/", cookie: cookies };

// Extract video ID
const getVideoID = (url) => {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/");
    if (url.includes("/video/")) return parts[parts.indexOf("video") + 1];
    if (url.includes("/play/")) {
      const nums = parts.filter(s => /^\d+$/.test(s));
      return nums[1] || nums[0];
    }
    return null;
  } catch { return null; }
};

// Fetch video + audio URLs
const getVideoAndAudio = async (id) => {
  if (!id) return null;

  // Force API request for 360p (qn=16 for 360p)
  const apiUrl = /^\d{4,8}$/.test(id)
    ? `https://api.bilibili.tv/intl/gateway/web/playurl?ep_id=${id}&device=wap&platform=web&qn=16&type=0`
    : `https://api.bilibili.tv/intl/gateway/web/playurl?s_locale=en_US&platform=web&aid=${id}&qn=16`;

  try {
    const { data } = await axios.get(apiUrl);
    if (!data?.data?.playurl) return null;

    // Pick video with quality <= 360p
    const videoInfo = data.data.playurl.video.find(
      v => v.video_resource?.url && v.stream_info?.quality <= 16
    );

    const audioInfo = data.data.playurl.audio_resource?.[0];

    if (!videoInfo || !audioInfo) return null;

    return {
      videoUrl: videoInfo.video_resource.url,
      audioUrl: audioInfo.url,
    };
  } catch (err) {
    console.error("Error fetching video/audio:", err.message);
    return null;
  }
};


// Download and merge video + audio
const downloadAndMerge = async (videoUrl, audioUrl, outputFile) => {
  const videoPath = path.join(DOWNLOAD_DIR, "video.mp4");
  const audioPath = path.join(DOWNLOAD_DIR, "audio.m4a");

  const videoResp = await axios.get(videoUrl, { responseType: "stream" });
  const audioResp = await axios.get(audioUrl, { responseType: "stream" });

  await new Promise((res, rej) => videoResp.data.pipe(fs.createWriteStream(videoPath)).on("finish", res).on("error", rej));
  await new Promise((res, rej) => audioResp.data.pipe(fs.createWriteStream(audioPath)).on("finish", res).on("error", rej));

  return new Promise((resolve, reject) => {
    const cmd = `ffmpeg -y -i "${videoPath}" -i "${audioPath}" -c copy "${outputFile}"`;
    exec(cmd, (err) => err ? reject(err) : resolve(outputFile));
  });
};

// Token-based secure download
const generateToken = () => crypto.randomBytes(16).toString("hex");
const tokens = {}; // token => file path

// API: request video
app.post("/api/download", async (req, res) => {
  const { url } = req.body;

  // 🔹 Prevent normal bilibili.com URLs
  if (url.includes("bilibili.com") && !url.includes("bilibili.tv")) {
    return res.status(400).json({ error: "Only bilibili.tv videos are supported." });
  }

  const videoID = getVideoID(url);
  const media = await getVideoAndAudio(videoID);
  if (!media) return res.status(400).json({ error: "Cannot fetch video/audio URLs" });

  const outputFile = path.join(DOWNLOAD_DIR, `${videoID}.mp4`);
  if (!fs.existsSync(outputFile)) {
    try { await downloadAndMerge(media.videoUrl, media.audioUrl, outputFile); }
    catch (err) { return res.status(500).json({ error: "Error downloading/merging video" }); }
  }

  const token = generateToken();
  tokens[token] = outputFile;

  // Return token and server video URL for preview
  res.json({ token, videoUrl: `/api/serve-video/${videoID}` });
});

// Serve video preview
app.get("/api/serve-video/:videoID", (req, res) => {
  const file = path.join(DOWNLOAD_DIR, `${req.params.videoID}.mp4`);
  if (!fs.existsSync(file)) return res.status(404).send("Video not found");
  res.sendFile(file);
});

// API: secure download via token
app.get("/api/secure-download/:token", (req, res) => {
  const { token } = req.params;
  const file = tokens[token];
  if (!file || !fs.existsSync(file)) return res.status(404).send("Invalid or expired token");
  delete tokens[token];
  res.download(file, path.basename(file));
});



// bilibili.com downloader

function extractBvid(url) {
  const match = url.match(/BV[0-9A-Za-z]+/);
  return match ? match[0] : null;
}

// 🔹 API Route
app.get("/api/video", async (req, res) => {
  try {
    const { url } = req.query;
    console.log("Url found")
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



app.get("/proxy-image", async (req, res) => {
  const url = req.query.url;
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" } // spoof headers
    });
    const buffer = await response.arrayBuffer();
    res.set("Content-Type", "image/jpeg");
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).send("Image fetch failed");
  }
});



const CLEANUP_INTERVAL = 30 * 60 * 1000;  
const VIDEO_MAX_AGE = 30 * 60 * 1000;   

const cleanupOldVideos = () => {
  fs.readdir(DOWNLOAD_DIR, (err, files) => {
    if (err) return console.error("Error reading Downloads folder:", err);

    files.forEach(file => {
      const filePath = path.join(DOWNLOAD_DIR, file);
      fs.stat(filePath, (err, stats) => {
        if (err) return console.error("Error reading file stats:", err);

        const now = Date.now();
        const fileAge = now - stats.mtimeMs; 
        if (fileAge > VIDEO_MAX_AGE) {
          fs.unlink(filePath, (err) => {
            if (err) console.error("Error deleting file:", err);
            else console.log(`Deleted old video: ${file}`);
          });
        }
      });
    });
  });
};

// Run cleanup every 5 minutes
setInterval(cleanupOldVideos, CLEANUP_INTERVAL);


app.listen(3000, () => console.log("🚀 Backend running on http://localhost:3000"));
