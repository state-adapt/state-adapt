import { Section } from '../../../../section-paths';

// Read apps/docs2/curated-api-docs.md before editing this file.
export const sections: Section[] = [
  {
    name: 'Route Navigations',
    items: [
      'navigations',
      'RouteNavigationsDirective',
      'RouteNavigation',
      'NavigationTarget',
    ],
  },
].map(({ name, items }) => ({
  name,
  items: items.map(symbol => ({
    params: { symbol },
    def: {
      symbol,
      path: `../../../api/typedoc/_state-adapt/angular-router/index/${symbol}.md`,
      link: `/api/angular-router/index/${symbol}`,
      section: name,
    },
  })),
}));
