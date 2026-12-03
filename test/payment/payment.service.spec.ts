import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull } from 'typeorm';

import { PaymentService } from 'src/payment/payment.service';
import { Payment } from 'src/payment/entities/payment.entity';
import { Account } from 'src/account/entities/account.entity';
import { AccountStatus } from 'src/account/enums/account-status.enum';
import { User } from 'src/user/entities/user.entity';
import { Customer } from 'src/customer/entities/customer.entity';
import { AccountService } from 'src/account/account.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { ValidRole } from 'src/auth/enums/validRoles.enum';
import { Actor } from 'src/auth/types/actor.type';

describe('PaymentService', () => {
  let service: PaymentService;
  let accountRepo: jest.Mocked<any>;
  let paymentRepo: jest.Mocked<any>;
  let dataSource: jest.Mocked<DataSource>;
  let mockManager: {
    findOne: jest.Mock;
    exists: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    softDelete: jest.Mock;
    createQueryBuilder: jest.Mock;
  };

  const buildAccount = (overrides: Partial<Account> = {}): Account =>
    ({
      id: 'account-uuid-1',
      remainingBalance: 1000,
      status: AccountStatus.ACTIVE,
      ...overrides,
    }) as Account;

  const adminActor = { id: 'admin-1', role: ValidRole.ADMIN } as Actor;
  const prestamistaActor = {
    id: 'prest-1',
    role: ValidRole.PRESTAMISTA,
  } as Actor;

  const stubManager = (userZoneIds: string[]): EntityManager => {
    const userWithZones = {
      id: 'prest-1',
      zones: userZoneIds.map((id) => ({ id })),
    };
    return {
      findOne: jest.fn().mockImplementation((entity: any, options: any) => {
        if (entity === Account) return accountRepo.findOne(options);
        if (entity === Payment) return paymentRepo.findOne(options);
        if (entity === User) return Promise.resolve(userWithZones);
        if (entity === Customer) {
          const customerZoneId = options?.where?.zone?.id ?? userZoneIds[0];
          return Promise.resolve({ id: 'c-1', zone: { id: customerZoneId } });
        }
        return Promise.resolve(null);
      }),
      exists: jest.fn().mockResolvedValue(false),
      create: jest.fn((_entity, data) => ({ ...data })),
      save: jest.fn(async (data) => data),
      softDelete: jest.fn(async () => ({ affected: 1 })),
      createQueryBuilder: jest.fn().mockImplementation(() => {
        const qb: any = {
          leftJoinAndSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          setLock: jest.fn().mockReturnThis(),
          getOne: jest.fn(),
        };
        qb.getOne.mockImplementation(() => {
          const whereArgs = qb.where.mock.calls[0];
          const id = whereArgs?.[1]?.id;
          if (typeof id !== 'string') return Promise.resolve(null);
          return accountRepo.findOne({
            where: { id },
            lock: { mode: 'pessimistic_write' },
          });
        });
        return qb;
      }),
    } as unknown as EntityManager;
  };

  beforeEach(async () => {
    mockManager = {
      findOne: jest.fn(),
      exists: jest.fn().mockResolvedValue(false),
      create: jest.fn((_entity, data) => ({ ...data })),
      save: jest.fn(async (data) => data),
      softDelete: jest.fn(async () => ({ affected: 1 })),
      createQueryBuilder: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        {
          provide: getRepositoryToken(Account),
          useValue: {
            findOne: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(Payment),
          useValue: {
            findOne: jest.fn(),
            find: jest.fn(),
            create: jest.fn((data) => data),
            save: jest.fn(),
            preload: jest.fn(),
            softDelete: jest.fn(),
          },
        },
        {
          provide: AccountService,
          useValue: {},
        },
        {
          provide: AnalyticsService,
          useValue: {},
        },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn(async (cb: any) => cb(mockManager)),
          },
        },
      ],
    }).compile();

    service = module.get<PaymentService>(PaymentService);
    accountRepo = module.get(getRepositoryToken(Account));
    paymentRepo = module.get(getRepositoryToken(Payment));
    dataSource = module.get(DataSource);

    mockManager.findOne.mockImplementation((entity: any, options: any) => {
      if (entity === Account) return accountRepo.findOne(options);
      if (entity === Payment) return paymentRepo.findOne(options);
      if (entity === User) return Promise.resolve(null);
      return Promise.resolve(null);
    });

    mockManager.createQueryBuilder.mockImplementation(() => {
      const qb: any = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        setLock: jest.fn().mockReturnThis(),
        getOne: jest.fn(),
      };
      qb.getOne.mockImplementation(() => {
        const whereArgs = qb.where.mock.calls[0];
        const id = whereArgs?.[1]?.id;
        if (typeof id !== 'string') return Promise.resolve(null);
        return accountRepo.findOne({
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
      });
      return qb;
    });
  });

  describe('create()', () => {
    const dto = {
      accountId: 'account-uuid-1',
      date: new Date('2025-01-15T10:00:00Z'),
      amount: 200,
    };

    it('should reject when account is not found', async () => {
      accountRepo.findOne.mockResolvedValue(null);

      await expect(service.create(dto, adminActor)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should reject a second live payment for the same account and Lima day', async () => {
      const account = buildAccount({ remainingBalance: 1000 });
      accountRepo.findOne.mockResolvedValue(account);
      mockManager.exists.mockResolvedValue(true);

      await expect(service.create(dto, adminActor)).rejects.toThrow(
        ConflictException,
      );

      expect(account.remainingBalance).toBe(1000);
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('should compare payment dates using America/Lima day boundaries', async () => {
      accountRepo.findOne.mockResolvedValue(buildAccount());

      await service.create(
        { ...dto, date: new Date('2025-01-16T03:00:00.000Z') },
        adminActor,
      );

      const existsOptions = mockManager.exists.mock.calls[0][1] as any;
      const [from, to] = existsOptions.where.date._value as Date[];
      expect(from.toISOString()).toBe('2025-01-15T05:00:00.000Z');
      expect(to.toISOString()).toBe('2025-01-16T04:59:59.999Z');
      expect(existsOptions.where.deletedAt._type).toBe('isNull');
    });

    it('should use a distinct range for the next America/Lima calendar day', async () => {
      accountRepo.findOne.mockResolvedValue(buildAccount());

      await service.create(
        { ...dto, date: new Date('2025-01-16T05:00:00.000Z') },
        adminActor,
      );

      const existsOptions = mockManager.exists.mock.calls[0][1] as any;
      const [from, to] = existsOptions.where.date._value as Date[];
      expect(from.toISOString()).toBe('2025-01-16T05:00:00.000Z');
      expect(to.toISOString()).toBe('2025-01-17T04:59:59.999Z');
    });

    it('should allow a replacement when no live payment occupies the Lima day', async () => {
      accountRepo.findOne.mockResolvedValue(buildAccount());
      mockManager.exists.mockResolvedValue(false);

      await expect(service.create(dto, adminActor)).resolves.toBeDefined();
      expect(mockManager.exists).toHaveBeenCalledWith(
        Payment,
        expect.objectContaining({
          where: expect.objectContaining({ accountId: dto.accountId }),
        }),
      );
    });

    it('should reject with BadRequestException when account is FINISHED', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({ status: AccountStatus.FINISHED }),
      );

      await expect(service.create(dto, adminActor)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('should reject with BadRequestException when amount exceeds remaining balance', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({ remainingBalance: 100 }),
      );

      await expect(service.create(dto, adminActor)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('should close the account with a confirmed overpayment while preserving the full payment amount', async () => {
      const account = buildAccount({ remainingBalance: 100 });
      accountRepo.findOne.mockResolvedValue(account);

      const saved = await service.create(
        { ...dto, amount: 125, closeWithOverpayment: true },
        adminActor,
      );

      expect((saved as Payment).amount).toBe(125);
      expect((saved as Payment).appliedAmount).toBe(100);
      expect(account.remainingBalance).toBe(0);
      expect(account.status).toBe(AccountStatus.FINISHED);
    });

    it('should wrap operations in a transaction with pessimistic_write lock on the account', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({ remainingBalance: 1000 }),
      );

      await service.create(dto, adminActor);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(accountRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: dto.accountId },
          lock: { mode: 'pessimistic_write' },
        }),
      );
    });

    it('should attribute the payment to the actor (not to a DTO userId)', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({
          remainingBalance: 1000,
          customer: { id: 'c-1', zone: { id: 'zone-A' } } as any,
        }),
      );
      mockManager.findOne.mockImplementation((entity: any, options: any) => {
        if (entity === Account) return accountRepo.findOne(options);
        if (entity === Payment) return paymentRepo.findOne(options);
        if (entity === User) {
          return Promise.resolve({
            id: prestamistaActor.id,
            zones: [{ id: 'zone-A' }],
          });
        }
        return Promise.resolve(null);
      });

      await service.create(dto, prestamistaActor);

      const created = mockManager.create.mock.calls[0][1] as any;
      expect(created.userId).toBe(prestamistaActor.id);
    });

    it('should deduct amount and keep status ACTIVE when balance remains > 0', async () => {
      const account = buildAccount({ remainingBalance: 1000 });
      accountRepo.findOne.mockResolvedValue(account);

      await service.create(dto, adminActor);

      expect(account.remainingBalance).toBe(800);
      expect(account.status).toBe(AccountStatus.ACTIVE);
      expect(mockManager.save).toHaveBeenCalledTimes(2);
    });

    it('should flip status to FINISHED when balance hits exactly 0', async () => {
      const account = buildAccount({ remainingBalance: 200 });
      accountRepo.findOne.mockResolvedValue(account);

      await service.create(dto, adminActor);

      expect(account.remainingBalance).toBe(0);
      expect(account.status).toBe(AccountStatus.FINISHED);
    });

    it('should allow payment against an OVERDUE account and keep status OVERDUE on partial payment', async () => {
      const account = buildAccount({
        remainingBalance: 500,
        status: AccountStatus.OVERDUE,
      });
      accountRepo.findOne.mockResolvedValue(account);

      await service.create({ ...dto, amount: 100 }, adminActor);

      expect(account.remainingBalance).toBe(400);
      expect(account.status).toBe(AccountStatus.OVERDUE);
    });

    it('should allow payment against an OVERDUE account and finish it on full payment', async () => {
      const account = buildAccount({
        remainingBalance: 200,
        status: AccountStatus.OVERDUE,
      });
      accountRepo.findOne.mockResolvedValue(account);

      await service.create({ ...dto, amount: 200 }, adminActor);

      expect(account.remainingBalance).toBe(0);
      expect(account.status).toBe(AccountStatus.FINISHED);
    });

    it('should allow payment against a CANCELLED account without blocking (only FINISHED blocks)', async () => {
      const account = buildAccount({
        remainingBalance: 500,
        status: AccountStatus.CANCELLED,
      });
      accountRepo.findOne.mockResolvedValue(account);

      await service.create({ ...dto, amount: 100 }, adminActor);

      expect(account.remainingBalance).toBe(400);
      expect(account.status).toBe(AccountStatus.CANCELLED);
    });

    it('should propagate the transaction error', async () => {
      accountRepo.findOne.mockRejectedValue(new Error('db down'));

      await expect(service.create(dto, adminActor)).rejects.toThrow('db down');
    });

    it('should reject Prestamista when account customer zone is not in their zones', async () => {
      const manager = stubManager(['zone-A']);
      accountRepo.findOne.mockResolvedValue(
        buildAccount({
          customer: { id: 'c-1', zone: { id: 'zone-foreign' } } as any,
        }),
      );
      (dataSource.transaction as jest.Mock).mockImplementationOnce(
        async (cb: any) => cb(manager),
      );

      await expect(service.create(dto, prestamistaActor)).rejects.toThrow(
        ForbiddenException,
      );
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('should allow Prestamista when account customer zone is in their zones', async () => {
      const manager = stubManager(['zone-A']);
      accountRepo.findOne.mockResolvedValue(
        buildAccount({
          customer: { id: 'c-1', zone: { id: 'zone-A' } } as any,
        }),
      );
      (dataSource.transaction as jest.Mock).mockImplementationOnce(
        async (cb: any) => cb(manager),
      );

      await service.create(dto, prestamistaActor);

      expect(manager.save).toHaveBeenCalledTimes(2);
    });

    it('should allow Admin to skip zone-scope', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({
          customer: { id: 'c-1', zone: { id: 'zone-foreign' } } as any,
        }),
      );

      await service.create(dto, adminActor);

      expect(mockManager.save).toHaveBeenCalledTimes(2);
    });
  });

  describe('update()', () => {
    const buildPayment = (overrides: Partial<Payment> = {}): Payment =>
      ({
        id: 'payment-uuid-1',
        amount: 100,
        accountId: 'account-uuid-1',
        account: { id: 'account-uuid-1' } as any,
        ...overrides,
      }) as Payment;

    it('should reject when payment is not found', async () => {
      paymentRepo.findOne.mockResolvedValue(null);

      await expect(service.update('missing', { amount: 50 })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should reject when target account is not found', async () => {
      paymentRepo.findOne.mockResolvedValue(buildPayment());
      accountRepo.findOne.mockResolvedValue(null);

      await expect(
        service.update('payment-uuid-1', { amount: 50 }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should reject moving a payment into an occupied Lima day before mutating balances', async () => {
      const account = buildAccount({ remainingBalance: 500 });
      const payment = buildPayment({
        amount: 100,
        date: new Date('2025-01-14T15:00:00.000Z'),
      });
      paymentRepo.findOne.mockResolvedValue(payment);
      accountRepo.findOne.mockResolvedValue(account);
      mockManager.exists.mockResolvedValue(true);

      await expect(
        service.update('payment-uuid-1', {
          date: new Date('2025-01-15T15:00:00.000Z'),
        }),
      ).rejects.toThrow(ConflictException);

      expect(account.remainingBalance).toBe(500);
      expect(payment.date.toISOString()).toBe('2025-01-14T15:00:00.000Z');
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('should exclude the edited payment from the daily uniqueness check', async () => {
      const account = buildAccount({ remainingBalance: 500 });
      const payment = buildPayment({
        amount: 100,
        date: new Date('2025-01-15T10:00:00.000Z'),
      });
      paymentRepo.findOne.mockResolvedValue(payment);
      accountRepo.findOne.mockResolvedValue(account);
      mockManager.exists.mockResolvedValue(false);

      await service.update('payment-uuid-1', {
        date: new Date('2025-01-15T18:00:00.000Z'),
      });

      const existsOptions = mockManager.exists.mock.calls[0][1] as any;
      expect(existsOptions.where.id._type).toBe('not');
      expect(existsOptions.where.id._value).toBe('payment-uuid-1');
      expect(payment.date.toISOString()).toBe('2025-01-15T18:00:00.000Z');
    });

    it('should reject when new amount would push balance below 0', async () => {
      paymentRepo.findOne.mockResolvedValue(buildPayment({ amount: 100 }));
      accountRepo.findOne.mockResolvedValue(
        buildAccount({ remainingBalance: 50 }),
      );

      await expect(
        service.update('payment-uuid-1', { amount: 200 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should refund the previous amount and deduct the new one on amount change', async () => {
      const account = buildAccount({ remainingBalance: 500 });
      paymentRepo.findOne.mockResolvedValue(buildPayment({ amount: 100 }));
      accountRepo.findOne.mockResolvedValue(account);

      const updated = await service.update('payment-uuid-1', { amount: 300 });

      expect(account.remainingBalance).toBe(300);
      expect((updated as Payment).amount).toBe(300);
      expect(mockManager.save).toHaveBeenCalledWith(account);
    });

    it('should revert status from FINISHED to ACTIVE when refund brings balance > 0', async () => {
      const account = buildAccount({
        remainingBalance: 0,
        status: AccountStatus.FINISHED,
      });
      paymentRepo.findOne.mockResolvedValue(buildPayment({ amount: 100 }));
      accountRepo.findOne.mockResolvedValue(account);

      await service.update('payment-uuid-1', { amount: 50 });

      expect(account.remainingBalance).toBe(50);
      expect(account.status).toBe(AccountStatus.ACTIVE);
    });

    it('should flip status to FINISHED when an OVERDUE account balance reaches 0 on update (regression)', async () => {
      const account = buildAccount({
        remainingBalance: 50,
        status: AccountStatus.OVERDUE,
      });
      paymentRepo.findOne.mockResolvedValue(buildPayment({ amount: 50 }));
      accountRepo.findOne.mockResolvedValue(account);

      await service.update('payment-uuid-1', { amount: 100 });

      expect(account.remainingBalance).toBe(0);
      expect(account.status).toBe(AccountStatus.FINISHED);
    });

    it('should keep status OVERDUE when an OVERDUE account update leaves balance > 0', async () => {
      const account = buildAccount({
        remainingBalance: 200,
        status: AccountStatus.OVERDUE,
      });
      paymentRepo.findOne.mockResolvedValue(buildPayment({ amount: 50 }));
      accountRepo.findOne.mockResolvedValue(account);

      await service.update('payment-uuid-1', { amount: 80 });

      expect(account.remainingBalance).toBe(170);
      expect(account.status).toBe(AccountStatus.OVERDUE);
    });

    it('should reject when accountId differs from the current payment account (no transfers)', async () => {
      const account = buildAccount({ remainingBalance: 500 });
      paymentRepo.findOne.mockResolvedValue(buildPayment({ amount: 100 }));
      accountRepo.findOne.mockResolvedValue(account);

      await expect(
        service.update('payment-uuid-1', { accountId: 'different-account' }),
      ).rejects.toThrow(BadRequestException);

      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('should accept accountId when it matches the current payment account (idempotent)', async () => {
      const account = buildAccount({ remainingBalance: 500 });
      paymentRepo.findOne.mockResolvedValue(buildPayment({ amount: 100 }));
      accountRepo.findOne.mockResolvedValue(account);

      await service.update('payment-uuid-1', {
        amount: 200,
        accountId: 'account-uuid-1',
      });

      expect(account.remainingBalance).toBe(400);
    });
  });

  describe('remove()', () => {
    it('should reject when payment is not found', async () => {
      paymentRepo.findOne.mockResolvedValue(null);

      await expect(service.remove('missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should refund the amount to the account', async () => {
      const account = buildAccount({ remainingBalance: 700 });
      paymentRepo.findOne.mockResolvedValue({
        id: 'payment-uuid-1',
        amount: 300,
        account: { id: 'account-uuid-1' },
      } as any);
      accountRepo.findOne.mockResolvedValue(account);

      const message = await service.remove('payment-uuid-1');

      expect(account.remainingBalance).toBe(1000);
      expect(mockManager.save).toHaveBeenCalledWith(account);
      expect(mockManager.softDelete).toHaveBeenCalledWith(
        Payment,
        'payment-uuid-1',
      );
      expect(message).toBe('Pago eliminado con éxito');
    });

    it('should restore only appliedAmount when deleting an overpayment', async () => {
      const account = buildAccount({
        remainingBalance: 0,
        status: AccountStatus.FINISHED,
      });
      paymentRepo.findOne.mockResolvedValue({
        id: 'payment-uuid-1',
        amount: 125,
        appliedAmount: 100,
        account: { id: 'account-uuid-1' },
      } as any);
      accountRepo.findOne.mockResolvedValue(account);

      await service.remove('payment-uuid-1');

      expect(account.remainingBalance).toBe(100);
      expect(account.status).toBe(AccountStatus.ACTIVE);
    });

    it('should revert status from FINISHED to ACTIVE when refund brings balance > 0', async () => {
      const account = buildAccount({
        remainingBalance: 0,
        status: AccountStatus.FINISHED,
      });
      paymentRepo.findOne.mockResolvedValue({
        id: 'payment-uuid-1',
        amount: 500,
        account: { id: 'account-uuid-1' },
      } as any);
      accountRepo.findOne.mockResolvedValue(account);

      await service.remove('payment-uuid-1');

      expect(account.remainingBalance).toBe(500);
      expect(account.status).toBe(AccountStatus.ACTIVE);
    });

    it('should propagate the transaction error', async () => {
      paymentRepo.findOne.mockRejectedValue(new Error('db down'));

      await expect(service.remove('payment-uuid-1')).rejects.toThrow('db down');
    });
  });

  describe('findAll() / findOne()', () => {
    it('findAll filters by accountId and returns payments for that account (admin)', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({ customer: { zone: { id: 'zone-A' } } as any }),
      );
      paymentRepo.find.mockResolvedValue([]);

      await service.findAll('account-uuid-1', adminActor);

      expect(paymentRepo.find).toHaveBeenCalledWith({
        where: { account: { id: 'account-uuid-1' }, deletedAt: IsNull() },
        relations: ['user'],
        withDeleted: true,
        order: { date: 'DESC', createdAt: 'DESC' },
      });
    });

    it('findAll keeps the collector loaded when the user was soft-deleted, without resurrecting soft-deleted payments', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({ customer: { zone: { id: 'zone-A' } } as any }),
      );
      paymentRepo.find.mockResolvedValue([]);

      await service.findAll('account-uuid-1', adminActor);

      const options = paymentRepo.find.mock.calls[0][0];
      // withDeleted lets the `user` relation resolve for soft-deleted users...
      expect(options.withDeleted).toBe(true);
      // ...so deleted payments must be excluded explicitly.
      expect(options.where.deletedAt).toEqual(IsNull());
    });

    it('findAll rejects Prestamista when account customer zone is not in their zones', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({
          customer: { zone: { id: 'zone-foreign' } } as any,
        }),
      );
      (dataSource.transaction as jest.Mock).mockImplementationOnce(
        async (cb: any) => cb(stubManager(['zone-A'])),
      );

      await expect(
        service.findAll('account-uuid-1', prestamistaActor),
      ).rejects.toThrow(ForbiddenException);
    });

    it('findAll allows Prestamista when account customer zone is in their zones', async () => {
      accountRepo.findOne.mockResolvedValue(
        buildAccount({
          customer: { zone: { id: 'zone-A' } } as any,
        }),
      );
      (dataSource.transaction as jest.Mock).mockImplementationOnce(
        async (cb: any) => cb(stubManager(['zone-A'])),
      );
      paymentRepo.find.mockResolvedValue([]);

      await service.findAll('account-uuid-1', prestamistaActor);

      expect(paymentRepo.find).toHaveBeenCalled();
    });

    it('findOne rejects Prestamista when payment account customer zone is not in their zones', async () => {
      paymentRepo.findOne.mockResolvedValue({
        id: 'payment-uuid-1',
        account: { customer: { zone: { id: 'zone-foreign' } } },
      } as any);
      (dataSource.transaction as jest.Mock).mockImplementationOnce(
        async (cb: any) => cb(stubManager(['zone-A'])),
      );

      await expect(
        service.findOne('payment-uuid-1', prestamistaActor),
      ).rejects.toThrow(ForbiddenException);
    });

    it('findOne rejects when payment does not exist', async () => {
      paymentRepo.findOne.mockResolvedValue(null);

      await expect(service.findOne('nope', adminActor)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
