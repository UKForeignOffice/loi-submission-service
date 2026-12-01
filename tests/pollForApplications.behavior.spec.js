import axios from 'axios'
import { Op } from 'sequelize'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../server/config/config.js'
import { logger } from '../server/config/logs.js'
import {
  checkForApplications,
  checkForEligibleApplications,
  placeBackInTheQueue,
  updateApplicationAsProcessing,
} from '../server/controllers/pollForApplicationsController.js'
import { Application, ExportedApplicationData, SubmissionAttempts, sequelize } from '../server/models/index.js'
import { HelperService } from '../server/services/HelperService.js'

let loggerErrorStub

describe('pollForApplications behavior', () => {
  beforeEach(() => {
    loggerErrorStub = vi.spyOn(logger, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('checkForEligibleApplications', () => {
    it('uses queued status and max retry threshold from config', async () => {
      const findOneStub = vi.spyOn(Application, 'findOne').mockResolvedValue(null)

      await checkForEligibleApplications()

      expect(findOneStub).toHaveBeenCalledOnce()
      expect(findOneStub).toHaveBeenCalledWith({
        where: {
          submitted: 'queued',
          submissionAttempts: {
            [Op.lt]: parseInt(config.maxRetryAttempts, 10),
          },
        },
        order: sequelize.random(),
      })
    })
  })

  describe('checkForApplications', () => {
    it('does nothing further when no eligible application exists', async () => {
      const findOneStub = vi.spyOn(Application, 'findOne').mockResolvedValue(null)
      const updateStub = vi.spyOn(Application, 'update').mockResolvedValue(undefined)

      await checkForApplications()

      expect(findOneStub).toHaveBeenCalledOnce()
      expect(updateStub).not.toHaveBeenCalled()
    })

    it('marks an application as failed when exported app data is missing', async () => {
      vi.spyOn(Application, 'findOne').mockResolvedValue({
        application_id: 1001,
        submissionAttempts: 1,
        serviceType: 1,
      })
      const updateStub = vi.spyOn(Application, 'update').mockResolvedValue([1])
      vi.spyOn(sequelize, 'query').mockResolvedValue([{ '?column?': 1 }])
      vi.spyOn(ExportedApplicationData, 'findOne').mockResolvedValue(null)

      await checkForApplications()

      expect(updateStub.mock.calls[0]).toEqual([{ submitted: 'processing' }, { where: { application_id: 1001 } }])
      expect(updateStub.mock.calls[1]).toEqual([{ submitted: 'failed' }, { where: { application_id: 1001 } }])
    })

    it('continues submitting a paid queued application downstream', async () => {
      vi.spyOn(Application, 'findOne').mockResolvedValue({
        application_id: 1001,
        submissionAttempts: 1,
        serviceType: 1,
      })
      vi.spyOn(sequelize, 'query').mockResolvedValue([{ '?column?': 1 }])
      const updateStub = vi.spyOn(Application, 'update').mockResolvedValue([1])
      vi.spyOn(ExportedApplicationData, 'findOne').mockResolvedValue({
        applicationType: 'Postal Service',
        unique_app_id: 'paid-ref',
        payment_reference: 999,
        payment_amount: '45.00',
        main_house_name: '1 Test Street',
      })
      vi.spyOn(HelperService, 'getEdmsAccessToken').mockResolvedValue('test-token')
      vi.spyOn(SubmissionAttempts, 'create').mockResolvedValue({})
      const postStub = vi.spyOn(axios, 'post').mockResolvedValue({
        status: 200,
        data: { applicationReference: 'application-ref', caseReference: 'case-ref' },
      })

      await checkForApplications()

      expect(postStub).toHaveBeenCalledOnce()
      expect(postStub.mock.calls[0][1].legalisationApplication.fields).toMatchObject({
        applicationReference: 'paid-ref',
        paymentReference: 999,
        paymentAmount: '45.00',
      })
      expect(updateStub).toHaveBeenLastCalledWith(
        {
          submitted: 'submitted',
          application_reference: 'application-ref',
          case_reference: 'case-ref',
          submissionAttempts: 2,
        },
        { where: { application_id: 1001 } },
      )
      expect(loggerErrorStub).not.toHaveBeenCalled()
    })

    it.each([1, 4])('rejects unpaid queued applications of service type %i before processing', async (serviceType) => {
      vi.spyOn(Application, 'findOne').mockResolvedValue({
        application_id: 1001,
        submissionAttempts: 1,
        serviceType,
      })
      const paymentQuery = vi.spyOn(sequelize, 'query').mockResolvedValue([])
      const updateStub = vi.spyOn(Application, 'update').mockResolvedValue([1])
      const exportStub = vi.spyOn(ExportedApplicationData, 'findOne')
      const postStub = vi.spyOn(axios, 'post')

      await checkForApplications()

      expect(paymentQuery).toHaveBeenCalledWith(
        'SELECT 1 FROM "ApplicationPaymentDetails" WHERE application_id = :application_id AND payment_complete IS TRUE AND payment_status = :payment_status',
        {
          replacements: { application_id: 1001, payment_status: 'AUTHORISED' },
          type: sequelize.QueryTypes.SELECT,
        },
      )
      expect(updateStub).toHaveBeenCalledExactlyOnceWith({ submitted: 'failed' }, { where: { application_id: 1001 } })
      expect(exportStub).not.toHaveBeenCalled()
      expect(postStub).not.toHaveBeenCalled()
      expect(loggerErrorStub).toHaveBeenCalledWith('Submission rejected for 1001: payment not authorised')
    })

    it('does not process or post when checking payment fails', async () => {
      vi.spyOn(Application, 'findOne').mockResolvedValue({
        application_id: 1001,
        submissionAttempts: 1,
        serviceType: 1,
      })
      vi.spyOn(sequelize, 'query').mockRejectedValue(new Error('Payment database unavailable'))
      const updateStub = vi.spyOn(Application, 'update')
      const postStub = vi.spyOn(axios, 'post')

      await checkForApplications()

      expect(updateStub).not.toHaveBeenCalled()
      expect(postStub).not.toHaveBeenCalled()
      expect(loggerErrorStub).toHaveBeenCalledWith('Error in processApplication: Error: Payment database unavailable')
    })
  })

  describe('error handling', () => {
    it('updateApplicationAsProcessing logs and returns undefined on update error', async () => {
      vi.spyOn(Application, 'update').mockRejectedValue(new Error('db down'))

      const result = await updateApplicationAsProcessing(123, true)

      expect(result).toBeUndefined()
      expect(loggerErrorStub).toHaveBeenCalledOnce()
      expect(loggerErrorStub).toHaveBeenCalledWith('Error in updateApplicationAsProcessing: Error: db down')
    })

    it('placeBackInTheQueue logs and returns undefined on update error', async () => {
      vi.spyOn(Application, 'update').mockRejectedValue(new Error('db down'))

      const result = await placeBackInTheQueue(123, 2)

      expect(result).toBeUndefined()
      expect(loggerErrorStub).toHaveBeenCalledOnce()
      expect(loggerErrorStub).toHaveBeenCalledWith('Error in placeBackInTheQueue: Error: db down')
    })
  })
})
