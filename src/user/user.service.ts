import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { PaginationUserDto } from './dto/pagination.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { DataSource, In, Repository } from 'typeorm';
import { Role } from 'src/role/entities/role.entity';
import { encryptPassword } from 'src/helpers/encryptPassword';
import { Zone } from 'src/zone/entities/zone.entity';
import { Payment } from 'src/payment/entities/payment.entity';
import { AccountStatus } from 'src/account/enums/account-status.enum';
import { assertIanaTimezone } from 'src/common/datetime/iana-timezone.validator';

@Injectable()
export class UserService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    @InjectRepository(Zone)
    private readonly zoneRepository: Repository<Zone>,
    @InjectRepository(Payment)
    private readonly paymentRepository: Repository<Payment>,
    private readonly dataSource: DataSource,
  ) {}

  async create(createUserDto: CreateUserDto) {
    const { zones, ...rest } = createUserDto;
    try {
      const role = await this.roleRepository.findOne({
        where: { id: createUserDto.role_id },
      });

      if (!role) {
        throw new NotFoundException('Role not found');
      }

      const user = this.userRepository.create({
        ...rest,
        role,
        password: encryptPassword(createUserDto.password),
      });

      const savedUser = await this.userRepository.save(user);

      if (zones) {
        await this.assingZones(savedUser.id, zones);
      }

      return savedUser;
    } catch (error: any) {
      if (error.code === '23505') {
        throw new ConflictException('Email already exists');
      }
      throw error;
    }
  }

  findAll(paginationDto: PaginationUserDto) {
    const { page = 1, limit = 10, search, all = false } = paginationDto;

    const query = this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.role', 'role')
      .leftJoinAndSelect('user.zones', 'zone');

    if (search) {
      const searchValue = `%${search}%`;
      query.andWhere('(user.name ILIKE :search OR user.email ILIKE :search)', {
        search: searchValue,
      });
    }

    if (all) {
      return query.getManyAndCount().then(([data, total]) => ({
        data,
        meta: {
          total,
          limit: total,
          totalPages: 1,
          currentPage: 1,
        },
      }));
    }

    const skip = (page - 1) * limit;
    query.skip(skip).take(limit);

    return query.getManyAndCount().then(([data, total]) => ({
      data,
      meta: {
        total,
        limit,
        totalPages: Math.ceil(total / limit),
        currentPage: page,
      },
    }));
  }

  async findCustomers(userId: string) {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      relations: ['zones', 'zones.customers'],
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const customers = user.zones.flatMap((zone) =>
      zone.customers.map((customer) => ({
        ...customer,
        zone,
        zoneId: zone.id,
      })),
    );

    return customers;
  }

  async findOne(id: string) {
    const user = await this.userRepository.findOne({ where: { id } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.userRepository.findOne({ where: { id } });
  }

  async getMe(actor: { id: string }) {
    const user = await this.userRepository.findOne({
      where: { id: actor.id },
      relations: ['role', 'zones'],
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  async findBy(field: keyof User, value: string) {
    return this.userRepository.findOne({
      where: { [field]: value },
      select: ['id', 'name', 'email', 'password', 'timezone'],
      relations: ['zones'],
    });
  }

  /**
   * Update only the user's IANA timezone column. Used by the auth pipeline
   * (X-Timezone header on login) and by the PATCH /users/me/timezone endpoint.
   *
   * Returns the updated User row so callers have the canonical state.
   */
  async updateTimezone(userId: string, timezone: string): Promise<User> {
    assertIanaTimezone(timezone);
    const existing = await this.userRepository.findOne({
      where: { id: userId },
    });
    if (!existing) {
      throw new NotFoundException(`User with id ${userId} not found`);
    }
    // Idempotent: no-op when the value is already the same. Avoids an UPDATE
    // round-trip and keeps the column touched-at timestamp clean.
    if (existing.timezone === timezone) {
      return existing;
    }
    await this.userRepository.update(userId, { timezone });
    const updated = await this.userRepository.findOne({
      where: { id: userId },
    });
    if (!updated) {
      // Row vanished between the two reads — should not happen in practice.
      throw new NotFoundException(`User with id ${userId} not found`);
    }
    return updated;
  }

  async update(id: string, updateUserDto: UpdateUserDto) {
    const { zones, ...rest } = updateUserDto;

    return this.dataSource.transaction(async (manager) => {
      const userRepo = manager.getRepository(User);
      const zoneRepo = manager.getRepository(Zone);

      const userDb = await userRepo.findOne({ where: { id } });
      if (!userDb) {
        throw new NotFoundException(`User with id ${id} not found`);
      }

      // Resolve zones only when the DTO provides them. Partial updates that
      // omit `zones` keep the existing assignment.
      const userZones: Zone[] | undefined =
        zones === undefined
          ? undefined
          : await Promise.all(
              zones.map(async (zoneId) => {
                const zoneFound = await zoneRepo.findOne({
                  where: { id: zoneId },
                });
                if (!zoneFound) {
                  throw new NotFoundException(
                    `Zone with id ${zoneId} not found`,
                  );
                }
                return zoneFound;
              }),
            );

      const user = await userRepo.preload({
        id,
        ...rest,
        // Only set password when explicitly provided. Passing undefined lets
        // TypeORM preserve the existing column value (select:false in the
        // entity means the existing row value stays put on save).
        password: rest.password ? encryptPassword(rest.password) : undefined,
        ...(userZones && { zones: userZones }),
      });

      if (!user) {
        throw new NotFoundException(`User with id ${id} not found`);
      }

      return userRepo.save(user);
    });
  }

  async remove(id: string) {
    const user = await this.userRepository.findOne({ where: { id } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    await this.userRepository.softDelete(id);

    return 'User deleted successfully';
  }

  async assingZones(userId: string, zoneIds: string[]) {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      relations: ['zones'],
    });

    if (!user) {
      throw new NotFoundException(`User with id ${userId} not found`);
    }

    // Validar las zonas
    const zones = await this.zoneRepository.findBy({ id: In(zoneIds) });

    if (zones.length !== zoneIds.length) {
      const invalidIds = zoneIds.filter(
        (id) => !zones.find((zone) => zone.id === id),
      );
      throw new NotFoundException(
        `Zones with ids ${invalidIds.join(', ')} not found`,
      );
    }

    // Asignar las zonas al usuario
    user.zones = zones;

    // Guardar cambios
    return this.userRepository.save(user);
  }

  async totalPaymentsToday(userId: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException(`User with id ${userId} not found`);
    }

    const payments = this.paymentRepository
      .createQueryBuilder('p')
      .innerJoin('p.account', 'a')
      .innerJoin('a.customer', 'c')
      .innerJoin('c.zone', 'z')
      .select('z.name', 'zone')
      .addSelect('SUM(p.amount)', 'total')
      .where(
        "DATE(p.date AT TIME ZONE 'America/Lima') = (CURRENT_TIMESTAMP AT TIME ZONE 'America/Lima')::date",
      )
      .andWhere('p.userId = :userId', { userId })
      .groupBy('z.id')
      .getRawMany();

    return payments;
  }

  async getAccounts(userId: string, zoneId: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException(`User with id ${userId} not found`);
    }

    const userDb = await this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.zones', 'zone')
      .leftJoinAndSelect('zone.customers', 'customer')
      .leftJoinAndSelect('customer.accounts', 'account')
      .where('account.status IN (:...activeStatuses)', {
        activeStatuses: [AccountStatus.ACTIVE, AccountStatus.OVERDUE],
      })
      .andWhere('user.id = :userId', { userId })
      .andWhere('zone.id = :zoneId', { zoneId })
      .getOne();

    if (!userDb) {
      return [];
    }

    const accounts = userDb.zones.flatMap((zone) => {
      return zone.customers.flatMap((customer) => {
        return customer.accounts.map((account) => ({
          ...account,
          customer,
          zone,
          zoneId: zone.id,
        }));
      });
    });

    return accounts;
  }
}
