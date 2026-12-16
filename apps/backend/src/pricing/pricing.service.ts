import { Injectable, BadRequestException } from '@nestjs/common';

export interface CalculatedPricing {
  aiMinPrice: number;
  aiRecommendedPrice: number;
  aiPremiumPrice: number;
  pricingExplanation: string;
  currency: string;
}

@Injectable()
export class PricingService {
  calculateFromAiRange(suggestedRange?: string): CalculatedPricing {
    const invalid = () => new BadRequestException('Enter an INR unit price or ascending range, e.g. ₹450 - ₹650.');
    if (typeof suggestedRange !== 'string' || suggestedRange.length > 80) throw invalid();
    const parts = suggestedRange.trim().split(/\s*(?:[-–—]|\bto\b)\s*/i);
    if (parts.length > 2) throw invalid();
    const values = parts.map(part => {
      const match = /^(?:₹|INR|Rs\.?)?\s*(\d{1,8}|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.(\d{1,2}))?$/i.exec(part);
      if (!match) throw invalid();
      const paise = Number(match[1]!.replace(/,/g, '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
      if (paise < 1 || paise > 9999999999) throw invalid();
      return paise;
    });
    const low = values[0]!;
    const high = values[1] ?? low;
    if (high < low) throw invalid();
    return {
      aiMinPrice: low / 100,
      aiRecommendedPrice: Math.round((low + high) / 2) / 100,
      aiPremiumPrice: high / 100,
      pricingExplanation: values.length === 1 ? 'Seller unit price' : 'Midpoint of seller-approved price range',
      currency: 'INR',
    };
  }
}
