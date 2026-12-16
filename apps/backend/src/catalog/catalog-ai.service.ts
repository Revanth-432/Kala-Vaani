import { GoogleGenerativeAI } from '@google/generative-ai';
import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class CatalogAiService {
  constructor(private readonly config: ConfigService) {}

  async analyze(image?: Express.Multer.File, audio?: Express.Multer.File) {
    if (!image?.buffer.length || !/^image\/(jpeg|png|webp)$/.test(image.mimetype) ||
        (audio && !/^audio\/(mpeg|mp3|mp4|m4a|wav|aac|x-caf)$/.test(audio.mimetype))) {
      throw new BadRequestException('Upload a craft photo and an optional voice note.');
    }
    const key = this.config.get<string>('GEMINI_API_KEY')?.trim();
    const unavailable = () => new ServiceUnavailableException('Catalog AI unavailable. Retry or enter details manually.');
    if (!key || key.startsWith('your-')) throw unavailable();
    const part = (file: Express.Multer.File) => ({
      inlineData: { data: file.buffer.toString('base64'), mimeType: file.mimetype },
    });
    const contents = [part(image), ...(audio ? [part(audio)] : [])];
    const prompt = `
You are an expert specialist in Indian traditional crafts, folk art, handloom, and market cataloging for marginalized artisans.
Analyze the attached craft photograph and the artisan's spoken voice note (which may be in Hindi, a regional Indian language, or English).

Extract structured product cataloging details adhering strictly to this JSON format:
{
  "title": "An attractive, authentic product title (e.g. 'Handcrafted Terracotta Diya with Madhubani Motifs')",
  "category": "Primary catalog category (e.g. 'Pottery & Ceramics', 'Textiles & Handloom', 'Folk Paintings', 'Woodwork', 'Jewelry', 'Home Decor')",
  "shortDescription": "An authentic, evocative 2-3 sentence description highlighting the craft technique, aesthetic, and cultural heritage.",
  "materials": ["Array", "of", "materials", "used", "like 'Clay', 'Natural Mineral Pigments'"],
  "craftType": "Specific traditional craft name (e.g. 'Terracotta Clay Art', 'Madhubani / Mithila Painting', 'Dokra Metal Craft')",
  "suggestedPriceRange": "Fair market price range in Indian Rupees (e.g. '₹450 - ₹650')"
}

Ensure all fields are present, accurate to traditional Indian craftsmanship, and format strictly as a JSON object.
`.trim();
    try {
      const model = new GoogleGenerativeAI(key).getGenerativeModel({
        model: this.config.get<string>('GEMINI_MODEL') || 'gemini-flash-lite-latest',
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
      });
      const response = await model.generateContent([...contents, prompt], { timeout: 45000 });
      const { title, category, shortDescription, materials, craftType, suggestedPriceRange } =
        JSON.parse(response.response.text());
      if (![title, category, shortDescription, craftType, suggestedPriceRange].every(v => typeof v === 'string') ||
          !Array.isArray(materials) || !materials.every(v => typeof v === 'string')) throw unavailable();
      return { title, category, shortDescription, materials, craftType, suggestedPriceRange };
    } catch {
      // SDK errors may contain provider request details.
      throw unavailable();
    }
  }
}
