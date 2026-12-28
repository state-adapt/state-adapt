---
definedIn: 
---

# Type Alias: NavigationTarget

> **NavigationTarget** = `string` \| `UrlTree` \| readonly `unknown`[] \| \{ `commands`: readonly `unknown`[]; `extras?`: `NavigationExtras`; \}

Defined in: lib/route-navigations/navigation-target.type.ts:8

Where a navigation goes: a URL string, a `UrlTree`, a commands array (what `routerLink` takes),
or commands with `NavigationExtras`. Relative commands resolve against the route that declared
the target.
