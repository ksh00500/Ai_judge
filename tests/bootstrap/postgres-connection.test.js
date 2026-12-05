import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../../src/server/store/postgres/connection.js'

test('a configured remote PostgreSQL host requires full certificate verification', () => {
  assert.throws(() => openDatabase('postgresql://localhost/fixture?host=database.invalid'),
    /sslmode=verify-full/)
  assert.throws(() => openDatabase('postgresql://database.invalid/fixture?sslmode=verify-ca'),
    /sslmode=verify-full/)
})

test('PostgreSQL rejects inconsistent TLS options before opening the pool', () => {
  assert.throws(() => openDatabase('postgresql://localhost/fixture?sslmode=verify-full&sslmode=disable'),
    /PostgreSQL 연결 설정/)
})
