import {
  createPiece,
  PieceAuth,
  PieceCategory,
} from '@activepieces/pieces-framework';
import { makeVoiceCall } from './lib/make-voice-call';

export const kartaVoiceCall = createPiece({
  displayName: 'Karta Voice Call',
  description:
    'Place an outbound Karta call and continue with its webhook result.',
  auth: PieceAuth.None(),
  minimumSupportedRelease: '0.96.0',
  logoUrl:
    'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"%3E%3Crect width="32" height="32" rx="7" fill="%236335ae"/%3E%3Cpath d="M9 7l4 5-2 3c1 3 3 5 6 6l3-2 5 3-2 3c-1 2-5 1-9-2-4-3-8-8-8-12z" fill="white"/%3E%3C/svg%3E',
  authors: ['getkarta'],
  categories: [PieceCategory.SALES_AND_CRM],
  actions: [makeVoiceCall],
  triggers: [],
});
