// Kholona occasion registry: public routes, SEO copy and API validation.

export type OccasionKey =
  | 'birthday'
  | 'proposal'
  | 'love'
  | 'apology'
  | 'anniversary'
  | 'thanks'
  | 'congratulations'
  | 'missyou'
  | 'wedding'
  | 'iloveyou'
  | 'newyear';

export interface Occasion {
  slug: string;
  label: string;
  short: string;
  symbol: string;
  vibe: string;
  title: string;
  description: string;
  seo: string;
}

export const OCCASIONS: Record<OccasionKey, Occasion> = {
  birthday: {
    slug: 'birthday-wish',
    label: 'Birthday wish',
    short: 'Birthday',
    symbol: '✧',
    vibe: 'Cute',
    title: 'Who’s your birthday person?',
    description: 'A midnight countdown, a cake to wish on, and their very own Birthday Wrapped.',
    seo: 'Create a personalized birthday wish website with a midnight countdown, an interactive cake, their own Birthday Wrapped, photos and a card for their story.',
  },
  proposal: {
    slug: 'romantic-proposal',
    label: 'Romantic proposal',
    short: 'Proposal',
    symbol: '♡',
    vibe: 'Romantic',
    title: 'Who gives you the butterflies?',
    description: 'A few butterflies. Your words. One lovely, honest question.',
    seo: 'Create a personal romantic proposal website with a candlelit reveal, editable question and thoughtful, pressure-free ways to respond.',
  },
  love: {
    slug: 'show-your-love',
    label: 'Show your love',
    short: 'Love note',
    symbol: '♡',
    vibe: 'Romantic',
    title: 'Who makes your world warmer?',
    description: 'Little reasons you love them, tucked into a world of their own.',
    seo: 'Make a personalized love letter website. Unfold sweet messages, add photos and a voice note, and share a little love with one link.',
  },
  apology: {
    slug: 'sorry-gift',
    label: 'Sorry gift',
    short: 'Sorry',
    symbol: '🥺',
    vibe: 'Cute',
    title: 'Who are you in trouble with?',
    description: 'A pleading teddy, your sorry, and one very important question.',
    seo: 'Make a cute sorry website for your partner: a pleading teddy, a sorry meter, sorry coupons and a Forgive me? question with a No button that runs away.',
  },
  anniversary: {
    slug: 'anniversary',
    label: 'Happy anniversary',
    short: 'Anniversary',
    symbol: '∞',
    vibe: 'Elegant',
    title: 'Who’s your favorite chapter?',
    description: 'Your little story, page by page. Here’s to the next chapter.',
    seo: 'Create a personalized anniversary website with a little storybook, your start date, memories, photos and an editable anniversary message.',
  },
  thanks: {
    slug: 'thank-you',
    label: 'Thank you',
    short: 'Thank you',
    symbol: '✿',
    vibe: 'Cute',
    title: 'Who deserves a little thank-you?',
    description: 'A tiny bouquet for someone who made a big difference.',
    seo: 'Send a personalized thank-you website with an interactive gratitude bouquet, thoughtful message templates and optional photos or voice notes.',
  },
  congratulations: {
    slug: 'congratulations',
    label: 'Congratulations',
    short: 'Congratulations',
    symbol: '✦',
    vibe: 'Elegant',
    title: 'Who’s having their big moment?',
    description: 'A little spotlight for their not-so-little achievement.',
    seo: 'Make a congratulations website for a new job, graduation, promotion or personal win. Add a message and share a small interactive celebration.',
  },
  missyou: {
    slug: 'miss-you',
    label: 'Miss you',
    short: 'Miss you',
    symbol: '☾',
    vibe: 'Emotional',
    title: 'Who feels a little far away?',
    description: 'A paper hug for the person you wish was a little closer.',
    seo: 'For the miles, and the moments between hellos. Send a travelling paper hug and a thoughtful note.',
  },
  wedding: {
    slug: 'wedding-invite',
    label: 'Wedding invite',
    short: 'Wedding',
    symbol: '❀',
    vibe: 'Elegant',
    title: 'Your wedding invite',
    description: 'A wedding invite your guests open like a wax-sealed envelope: story pages for every function, maps, calendar, your song, and a personal link for each guest.',
    seo: 'Create a digital wedding invitation: a wax-sealed envelope from your families, story pages for Haldi, Mehendi, Sangeet and the wedding with Google Maps and calendar, Hindi wedding music, and a personal link for every guest.',
  },
  iloveyou: {
    slug: 'i-love-you',
    label: 'I love you portrait',
    short: 'I love you',
    symbol: '♥',
    vibe: 'Romantic',
    title: 'Their face, in I love you',
    description: 'Their photo, written only with “I love you” in 11 Indian languages. They watch the words become their face, then paint its colours back with a finger.',
    seo: 'Make an “I love you” portrait: upload their photo and it is rewritten with “I love you” in Hindi, Bengali, Tamil, Telugu, Marathi and more. They watch their face appear and colour it in with a finger.',
  },
  newyear: {
    slug: 'new-year',
    label: 'You’re my new year',
    short: 'New Year',
    symbol: '✦',
    vibe: 'Elegant',
    title: 'You’re my new year',
    description: 'Their photo on the cover of a one-copy 2027 magazine: “You’re my 2027.” Twelve months flow by, all with you, then one promise and one wish: stay exactly the same.',
    seo: 'Put your partner on the cover of a one-copy 2027 magazine: “You’re my 2027.” Twelve months flow by, all with you, then one promise and one New Year wish: that you stay exactly the same.',
  },
};

export const OCCASION_KEYS = Object.keys(OCCASIONS) as OccasionKey[];

export const OCCASION_SLUGS = new Map<string, OccasionKey>(
  OCCASION_KEYS.map((key) => [OCCASIONS[key].slug, key]),
);

export function isOccasionKey(value: unknown): value is OccasionKey {
  return typeof value === 'string' && Object.hasOwn(OCCASIONS, value);
}
