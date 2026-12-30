import { createPiece, PieceAuth, PieceCategory } from '@activepieces/pieces-framework';
import { apiCall } from './lib/actions/api-call';
import { llmCall } from './lib/actions/llm-call';

export const kartaAction = createPiece({
  displayName: 'Action',
  description: 'Call an API or extract structured data from text.',
  logoUrl: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"%3E%3Crect width="32" height="32" rx="7" fill="%237438ce"/%3E%3Cpath d="M18 5 8 18h7l-1 9 10-14h-7z" fill="white"/%3E%3C/svg%3E',
  auth: PieceAuth.None(),
  minimumSupportedRelease: '0.96.0',
  categories: [PieceCategory.CORE],
  authors: ['getkarta'],
  actions: [apiCall, llmCall],
  triggers: [],
});
