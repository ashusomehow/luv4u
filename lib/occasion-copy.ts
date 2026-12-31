import type { OccasionKey } from './occasions';

/**
 * Landing-page text the gift engine (public/legacy/app.js) also sets on the client.
 * It is rendered on the server too, so crawlers and first paint see the occasion-specific
 * page. tests/seo.test.ts fails if these drift from the engine.
 */
export interface HeroCopy {
  /** Inner HTML of the <h1>; the engine uses the same string. */
  headingHtml: string;
  lead: string;
  cta: string;
  /** The four scenes of the recipient journey, in order. */
  journey: [string, string, string, string];
}

export const HERO: Record<OccasionKey, HeroCopy> = {
  birthday: {
    headingHtml: 'A birthday wish.<br>A whole little<br><em>world.</em>',
    lead: 'A midnight countdown, a cake to wish on, and their very own Birthday Wrapped.',
    cta: 'Make a birthday wish',
    journey: ['A midnight countdown', 'Make a wish', 'Their Birthday Wrapped', 'A card for their story'],
  },
  proposal: {
    headingHtml: 'A brave question.<br>A little room for<br><em>butterflies.</em>',
    lead: 'A few butterflies. Your words. One lovely, honest question.',
    cta: 'Make a romantic proposal',
    journey: ['Let the lights in', 'A note from the heart', 'The little question', 'Room for an honest answer'],
  },
  love: {
    headingHtml: 'No big occasion.<br>Just a whole lot of<br><em>love.</em>',
    lead: 'Little reasons you love them, tucked into a world of their own.',
    cta: 'Send a little love',
    journey: ['A little light', 'Unfold three hearts', 'Your love letter', 'A little love back'],
  },
  apology: {
    headingHtml: 'A tiny sorry.<br>A very big<br><em>pleeease.</em>',
    lead: 'A pleading teddy, your sorry, and one very important question.',
    cta: 'Make my sorry 🥺',
    journey: ['A pouty little hello', 'How sorry am I? (Very.)', 'Sorry coupons and my note', 'Forgive me? 🥺'],
  },
  anniversary: {
    headingHtml: 'Your little story.<br>Another lovely<br><em>chapter.</em>',
    lead: 'Your little story, page by page. Here’s to the next chapter.',
    cta: 'Celebrate your story',
    journey: ['Light up our little world', 'Turn the storybook pages', 'A note for this chapter', 'Here’s to what comes next'],
  },
  thanks: {
    headingHtml: 'A little bouquet.<br>A whole lot of<br><em>thank you.</em>',
    lead: 'A tiny bouquet for someone who made a big difference.',
    cta: 'Make a little thank-you',
    journey: ['A little light for you', 'Gather a gratitude bouquet', 'The words behind the flowers', 'All the appreciation'],
  },
  congratulations: {
    headingHtml: 'Their little win.<br>A very well-earned<br><em>spotlight.</em>',
    lead: 'A little spotlight for their not-so-little achievement.',
    cta: 'Celebrate their moment',
    journey: ['Step into the spotlight', 'Untie your celebration ribbon', 'A note of pure pride', 'A well-earned confetti moment'],
  },
  missyou: {
    headingHtml: 'A paper hug.<br>For the one you<br><em>miss.</em>',
    lead: 'A paper hug for the person you wish was a little closer.',
    cta: 'Send a paper hug',
    journey: ['A light across the distance', 'Catch a paper hug', 'A note from over here', 'Until the next hello'],
  },
  wedding: {
    headingHtml: 'Your big day.<br>An invite they’ll<br><em>remember.</em>',
    lead: 'A wedding invite your guests open like a wax-sealed envelope: story pages for every function, maps, calendar, your song, and a personal link for each guest.',
    cta: 'Make our wedding invite',
    journey: ['A sealed envelope with their name', 'Marigolds part, your names in gold', 'Every function, with maps', 'A countdown to your big day'],
  },
  iloveyou: {
    headingHtml: 'I love you.<br>Written so many times<br>it became <em>you.</em>',
    lead: 'Their photo, written only with “I love you” in 11 Indian languages. They watch the words become their face, then paint its colours back with a finger.',
    cta: 'Make their portrait',
    journey: ['Someone wrote “I love you” for you', 'The words become their face', 'A finger paints their colours back', 'Your note, and a picture to keep'],
  },
  newyear: {
    headingHtml: 'Make them the cover<br>of your <em>2027.</em>',
    lead: 'Their photo on the cover of a one-copy 2027 magazine: “You’re my 2027.” Twelve months flow by, all with you, then one promise and one wish: stay exactly the same.',
    cta: 'Make their New Year card',
    journey: ['They hold to print their one-copy cover', 'Their face on the cover: “You’re my 2027.”', 'Twelve months flow by, all with you', 'One promise, and one wish: stay exactly the same'],
  },
};
