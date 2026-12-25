import test from 'node:test';
import assert from 'node:assert/strict';
import {formatFinancialAccountingDay,formatKnownRecordingTime} from '../app/invoice-date-display.ts';
import {formatDate,formatDateTime} from '../app/domain.ts';

const calendar = day => formatDate(day,{day:'2-digit',month:'2-digit',year:'numeric',timeZone:'UTC'});

test('financial register shows the effective accounting day only, even for a backdated entry',()=>{
 const day='2026-12-10',when='2026-12-11T15:42:00.000Z';
 assert.equal(formatFinancialAccountingDay({businessDate:day,occurredAt:when,recordedAt:when}),calendar(day));
 assert.equal(formatFinancialAccountingDay({occurredAt:when}),calendar('2026-12-11'));
 assert.equal(formatFinancialAccountingDay({businessDate:'not-a-date',occurredAt:when}),calendar('2026-12-11'));
 assert.equal(formatFinancialAccountingDay({occurredAt:'not-a-date'}),'—');
 assert.equal(formatFinancialAccountingDay({businessDate:day}),calendar(day));
});

test('recording time is independently displayed only if an actual timestamp is known',()=>{
 const when='2026-12-11T15:42:00.000Z';
 assert.equal(formatKnownRecordingTime(when),formatDateTime(when));
 for(const value of [null,undefined,'','2026-12-10','2026-02-31T99:99:00Z','invalid'])assert.equal(formatKnownRecordingTime(value),null,String(value));
});
