'use strict';

/**
 * vision.js — Groq Vision API Version
 * Extracts name and birthday from a flyer image using Groq Vision.
 */

const fs = require('fs');
const { Groq } = require('groq-sdk');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// .env එකෙන් මොඩල් නම ලබා ගැනීම (නැත්නම් default එකක් පාවිච්චි කරයි)
const VISION_MODEL = process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b';

/**
 * Convert local image file to base64 data URL required by Groq Vision
 */
function imageToBase64DataUrl(filePath) {
  const bitmap = fs.readFileSync(filePath);
  return `data:image/${filePath.endsWith('.png') ? 'png' : 'jpeg'};base64,${Buffer.from(bitmap).toString('base64')}`;
}

async function extractBirthdayDetails(imagePath) {
  try {
    const imageUrl = imageToBase64DataUrl(imagePath);

    let completion;
    let retries = 3;
    while (retries > 0) {
      try {
        completion = await groq.chat.completions.create({
          model: VISION_MODEL, // 👈 .env එකෙන් එන Model එක මෙතැනට වැටේ
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `Analyze this image. Determine if it is a completed Birthday Greeting Design (Flyer) or just a raw photograph of a person. A completed flyer will have decorative text like 'Happy Birthday', graphics, and a prominently displayed date. If it is just a raw photograph (even if it has a watermark), return exactly the JSON object: {"status": "IGNORE"}. If it IS a completed flyer, extract the name and date and return the JSON object: {"status": "OK", "name": "Kasun Perera", "birthday": "${new Date().getFullYear()}-09-18"}. Do not include any markdown formatting or extra text.`
                },
                {
                  type: 'image_url',
                  image_url: {
                    url: imageUrl
                  }
                }
              ]
            }
          ],
          temperature: 0.1,
          response_format: { type: 'json_object' }
        });
        break; // සාර්ථක වුණොත් ලූප් එකෙන් එළියට එනවා
      } catch (err) {
        if (err.status === 429 || (err.message && err.message.includes('429')) || (err.message && err.message.includes('Rate limit reached'))) {
          retries--;
          console.warn(`[Vision] ⚠️ Groq Rate limit reached. Waiting 10 seconds before retry... (Retries left: ${retries})`);
          if (retries === 0) throw err;
          await new Promise(res => setTimeout(res, 10000)); // තත්පර 10ක් නවතිනවා
        } else {
          throw err; // වෙනත් error එකක් නම් කෙලින්ම throw කරනවා
        }
      }
    }

    const rawResponse = completion.choices[0]?.message?.content;
    if (!rawResponse) return null;

    const data = JSON.parse(rawResponse.trim());

    if (data?.status === 'IGNORE') {
      return { status: 'IGNORE' };
    }

    if (data?.status !== 'OK' || typeof data.name !== 'string' ||
        typeof data.birthday !== 'string' || !data.name.trim() || !data.birthday.trim()) {
      console.error('[Vision] Groq JSON missing fields:', data);
      return null;
    }

    return {
      status: 'OK',
      name: data.name.trim(),
      birthday: data.birthday.trim()
    };
  } catch (err) {
    console.error('[Vision] Groq API Error:', err.message);
    return null;
  }
}

module.exports = { extractBirthdayDetails };
