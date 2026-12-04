import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';

import { analyzeFile, analyzeProject } from './spaghetti-analysis';
import { CommandRecognizer } from './recognizers';

describe('spaghetti call-graph', () => {
  it('accumulates same-file call-to-declaration line and scope distance', () => {
    const caller = analyzeFile(
      `function leaf(resource: { value: number }) {
  resource.value = 1;
}

function caller(resource: { value: number }) {
  leaf(resource);
}`,
      'source.ts',
      { scoring: { declarationLineDistanceWeight: 2 } },
    ).functions.find(fn => fn.name === 'caller')?.commands[0];

    expect(caller?.distance.declarationLine).toBe(6);
    expect(caller?.distance.scope).toBe(1);
    expect(caller?.distance.functionCall).toBe(1);
    expect(caller?.distance.file).toBe(0);
    expect(caller?.scoreBreakdown.declarationLineDistance).toBe(12);
  });

  it('keeps commands on a project call result that start where the call starts', () => {
    const result = analyzeFile(`let shared = { x: 0, items: [0] };
function pick(state: { x: number; items: number[] }) { return state; }
function assign() { pick(shared).x = 1; }
function bump() { pick(shared).x++; }
function append() { pick(shared).items.push(1); }
function call() { pick(shared); }`);
    const commandsOf = (name: string) =>
      result.functions.find(fn => fn.name === name)?.commands ?? [];

    // Each command is on `shared`, returned through `pick`.
    expect(commandsOf('assign')).toEqual([
      expect.objectContaining({
        kind: 'property-assignment',
        resource: 'pick(shared).x',
      }),
    ]);
    expect(commandsOf('bump')).toEqual([
      expect.objectContaining({ kind: 'increment', resource: 'pick(shared).x' }),
    ]);
    expect(commandsOf('append')).toEqual([
      expect.objectContaining({
        kind: 'discarded-call',
        call: 'pick(shared).items.push',
        resource: 'pick(shared).items',
      }),
    ]);
    for (const name of ['assign', 'bump', 'append'])
      expect(commandsOf(name)[0].resourceProvenance).toEqual({
        confidence: 'proven',
        origins: [expect.objectContaining({ kind: 'allocation' })],
      });
    // The discarded call itself is still replaced by what `pick` does, which is nothing.
    expect(commandsOf('call')).toEqual([]);
  });

  it('does not resolve a method call to a project function with the same name', () => {
    const result = analyzeFile(`let shared = { items: [0] };
function push() {
  shared.items.push(1);
}
function other() {
  shared.items.push(2);
}`);

    for (const name of ['push', 'other'])
      expect(result.functions.find(fn => fn.name === name)?.commands).toEqual([
        expect.objectContaining({
          kind: 'discarded-call',
          call: 'shared.items.push',
          resource: 'shared',
          callPath: [],
        }),
      ]);
  });

  it('terminates recursive graphs while retaining reachable direct commands once per path', () => {
    const result = analyzeFile(`function left() { window.left = 1; right(); }
function right() { window.right = 1; left(); }`);
    const left = result.functions.find(fn => fn.name === 'left');
    const right = result.functions.find(fn => fn.name === 'right');

    expect(left?.commands.map(command => command.resource)).toEqual(['window', 'window']);
    expect(right?.commands.map(command => command.resource)).toEqual([
      'window',
      'window',
    ]);
    expect(left?.commands.map(command => command.originFunction)).toEqual([
      left?.functionId,
      right?.functionId,
    ]);
    expect(right?.commands.map(command => command.originFunction)).toEqual([
      right?.functionId,
      left?.functionId,
    ]);
  });

  it('retains discarded-call classification while attaching recognized API names', () => {
    const result = analyzeFile(`
import { store } from '@state-adapt/core';
import { signal } from '@angular/core';
import { Subject } from 'rxjs';
import { useReducer, useState } from 'react';
function mutate() {
  const values = [];
  const map = new Map();
  const element = document.body;
  const count = signal(0);
  const subject = new Subject();
  const [value, setValue] = useState(0);
  const [state, reactDispatch] = useReducer(reducer, {});
  values.push(value);
  map.set('key', value);
  element.setAttribute('data-value', String(value));
  store.update(value);
  count.set(value);
  subject.next(value);
  setValue(value);
  component.setState({ value });
  reactDispatch({ type: 'change' });
}`);
    const commands = result.functions.find(fn => fn.name === 'mutate')?.commands ?? [];

    expect(commands).toHaveLength(9);
    expect(commands.every(command => command.kind === 'discarded-call')).toBe(true);
    expect(commands.slice(0, 2).map(command => command.api)).toEqual([
      'Array.push',
      'Map/Set.set',
    ]);
    expect(commands.slice(2).every(command => !command.recognizer && !command.api)).toBe(
      true,
    );
  });

  it('uses general detection for awaited and syntax-wrapped discarded calls', () => {
    const commands = analyzeFile(`const subject = new Subject();
async function emit() {
  await (subject.next(1));
  (subject.next(2)) as void;
}`).functions.find(fn => fn.name === 'emit')?.commands;

    expect(commands).toHaveLength(2);
    expect(commands?.every(command => command.kind === 'discarded-call')).toBe(true);
    expect(commands?.every(command => !command.recognizer && !command.api)).toBe(true);
  });

  it('does not recognize void-only mutation APIs in value contexts', () => {
    const commands = analyzeFile(`
import { store } from '@state-adapt/core';
import { signal } from '@angular/core';
import { Subject } from 'rxjs';
import { useReducer, useState } from 'react';
function mutate() {
  const element = document.body;
  const count = signal(0);
  const subject = new Subject();
  const [value, setValue] = useState(0);
  const [state, reactDispatch] = useReducer(reducer, {});
  return [
    element.setAttribute('data-value', String(value)),
    element.remove(),
    element.classList.add('active'),
    store.update(value),
    count.set(value),
    subject.next(value),
    setValue(value),
    component.setState({ value }),
    reactDispatch({ type: 'change' }),
  ];
}`).functions.find(fn => fn.name === 'mutate')?.commands;

    expect(commands).toEqual([]);
  });

  it('recognizes mutation APIs with usable return values in value contexts', () => {
    const commands = analyzeFile(`function mutate() {
  const values = [];
  const map = new Map();
  const element = document.body;
  const replacement = document.createElement('div');
  return [
    values.push(1),
    values.pop(),
    map.set('key', 1),
    map.delete('key'),
    element.appendChild(replacement),
    element.removeChild(replacement),
    element.insertAdjacentElement('beforeend', replacement),
    element.toggleAttribute('hidden'),
    element.classList.replace('old', 'new'),
    element.classList.toggle('active'),
  ];
}`).functions.find(fn => fn.name === 'mutate')?.commands;

    expect(commands?.map(command => command.recognizer)).toEqual([
      'javascript',
      'javascript',
      'javascript',
      'javascript',
      'dom',
      'dom',
      'dom',
      'dom',
      'dom',
      'dom',
    ]);
    expect(commands?.every(command => command.kind === 'api-command')).toBe(true);
  });

  it('limits built-in fallback APIs to the audited value-returning methods', () => {
    const apis = analyzeFile(`
function mutate() {
  const values = [];
  const map = new Map();
  const set = new Set();
  const element = document.body;
  const replacement = document.createElement('div');
  return [
    values.copyWithin(0, 1),
    values.fill(1),
    values.pop(),
    values.push(1),
    values.reverse(),
    values.shift(),
    values.sort(),
    values.splice(0, 1),
    values.unshift(1),
    set.add(1),
    map.delete('key'),
    map.set('key', 1),
    element.appendChild(replacement),
    element.insertAdjacentElement('beforeend', replacement),
    element.removeChild(replacement),
    element.replaceChild(replacement, element.firstChild),
    element.toggleAttribute('hidden'),
    element.classList.replace('old', 'new'),
    element.classList.toggle('active'),
  ];
}`)
      .functions.find(fn => fn.name === 'mutate')
      ?.commands.map(command => command.api);

    expect(apis).toEqual([
      'Array.copyWithin',
      'Array.fill',
      'Array.pop',
      'Array.push',
      'Array.reverse',
      'Array.shift',
      'Array.sort',
      'Array.splice',
      'Array.unshift',
      'Map/Set.add',
      'Map/Set.delete',
      'Map/Set.set',
      'DOM.appendChild',
      'DOM.insertAdjacentElement',
      'DOM.removeChild',
      'DOM.replaceChild',
      'DOM.toggleAttribute',
      'DOMTokenList.replace',
      'DOMTokenList.toggle',
    ]);
  });
});
