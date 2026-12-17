import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { expiredHistoryIds } from './retention.mjs';

const now = 2000000000000, day = 86400000;
test('history retention is disabled by default', () => assert.deepEqual(expiredHistoryIds([{id:'a', createdAt:0}]), []));
test('expires exactly at cutoff, preserves newer entries', () => assert.deepEqual(expiredHistoryIds([{id:'old',createdAt:now-2*day},{id:'boundary',createdAt:now-day},{id:'new',createdAt:now-day+1}],{enabled:true,retentionDays:1,now}), ['old','boundary']));
test('rejects invalid policy or ambiguous records before returning any ids', () => {
  for (const bad of [0,-1,1.5,3651,NaN]) assert.throws(() => expiredHistoryIds([], {enabled:true,retentionDays:bad,now}));
  for (const rows of [[{id:'a',createdAt:0},{id:'a',createdAt:0}],[{id:'',createdAt:0}],[{id:'a',createdAt:now+1}],[{id:'a',createdAt:'0'}]]) assert.throws(() => expiredHistoryIds(rows,{enabled:true,retentionDays:1,now}));
});
test('explicitly disabled never identifies records for deletion', () => assert.deepEqual(expiredHistoryIds([{id:'a',createdAt:0}],{enabled:false,retentionDays:1,now}),[]));
