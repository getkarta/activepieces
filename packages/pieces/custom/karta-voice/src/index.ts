import { createPiece, PieceAuth, PieceCategory } from '@activepieces/pieces-framework';
import { makePhoneCallAction } from './lib/actions/make-phone-call';

export const kartaVoice = createPiece({
    displayName: 'Karta Voice',
    description: 'Place and manage outbound voice calls using Karta Voice Agents.',
    minimumSupportedRelease: '0.36.1',
    logoUrl: 'https://cdn.activepieces.com/pieces/phone.png',
    categories: [PieceCategory.COMMUNICATION],
    auth: PieceAuth.None(),
    authors: ['getkarta'],
    actions: [makePhoneCallAction],
    triggers: [],
});
