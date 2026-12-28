---
definedIn: 
---

# Class: RouteNavigationsDirective

Defined in: lib/route-navigations/route-navigations.directive.ts:33

Runs the `navigations(...)` declared by the routes this outlet renders. This is the only place
that turns navigation events into router calls; when several fire, the Router's own rule applies
(the latest navigation wins).

Navigations are subscribed to once the navigation that activated the route has settled, and are
unsubscribed from when the route's component is deactivated.
