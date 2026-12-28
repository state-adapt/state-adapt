---
definedIn: 
---

# Function: navigations()

> **navigations**\<`C`\>(...`routeNavigations`): `Data`

Defined in: lib/route-navigations/navigations.function.ts:22

Declares, in the route config, every reactive navigation out of a route:

```ts
{
  path: 'editor',
  component: EditorComponent,
  data: navigations<EditorComponent>(
    ({ component }) => component.saved$.pipe(map(doc => ['/docs', doc.id])),
    () => inject(Session).expired$.pipe(map(() => '/')),
  ),
}
```

Put navigations that apply everywhere on a componentless parent route. They run while an
outlet with `saRouteNavigations` renders the route (`<router-outlet saRouteNavigations />`).

## Type Parameters

### C

`C` = `unknown`

## Parameters

### routeNavigations

...[`RouteNavigation`](RouteNavigation.md)\<`C`\>[]

## Returns

`Data`
