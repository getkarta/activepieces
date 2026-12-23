import { FastifyInstance } from 'fastify'
import { StatusCodes } from 'http-status-codes'
import { setupTestEnvironment, teardownTestEnvironment } from '../../../helpers/test-setup'

let app: FastifyInstance | null = null

beforeAll(async () => {
    app = await setupTestEnvironment()
})

afterAll(async () => {
    await teardownTestEnvironment()
})

describe('Flags API', () => {
    describe('GET /v1/flags', () => {
        afterEach(() => {
            vi.unstubAllEnvs()
        })

        it('should return flags without authentication', async () => {
            vi.stubEnv('AP_REPEAT_WHILE_ENABLED', undefined)
            const response = await app?.inject({
                method: 'GET',
                url: '/api/v1/flags',
            })

            expect(response?.statusCode).toBe(StatusCodes.OK)
            const body = response?.json()

            expect(body.REPEAT_WHILE_ENABLED).toBe(true)
            expect(body).toHaveProperty('ENVIRONMENT')
            expect(typeof body.ENVIRONMENT).toBe('string')
            expect(body).toHaveProperty('WEBHOOK_URL_PREFIX')
            expect(typeof body.WEBHOOK_URL_PREFIX).toBe('string')
            expect(body).not.toHaveProperty('EMBED_SUBDOMAIN_URL')
        })

        it('reports Repeat While as disabled when explicitly switched off', async () => {
            vi.stubEnv('AP_REPEAT_WHILE_ENABLED', 'false')
            const response = await app?.inject({ method: 'GET', url: '/api/v1/flags' })
            expect(response?.json().REPEAT_WHILE_ENABLED).toBe(false)
        })
    })
})
