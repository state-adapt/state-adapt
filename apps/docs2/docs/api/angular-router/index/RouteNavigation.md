---
definedIn: 
---

# Type Alias: RouteNavigation()\<C\>

> **RouteNavigation**\<`C`\> = (`context`) => `Observable`\<[`NavigationTarget`](NavigationTarget.md)\>

Defined in: lib/route-navigations/route-navigation.type.ts:11

A function that returns an observable of navigation targets for an active route.
Whenever the observable emits, the router navigates to that target.

Runs in an injection context so it can `inject()` services and event sources.

## Type Parameters

### C

`C` = `unknown`

## Parameters

### context

#### component

`C`

The component rendered for the route (for a componentless route: for its active child).

#### route

`ActivatedRoute`

The activated route that declared the navigation. Relative targets resolve against it.

## Returns

`Observable`\<[`NavigationTarget`](NavigationTarget.md)\>
