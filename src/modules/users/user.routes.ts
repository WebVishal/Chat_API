import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import { sendSuccess } from '../../utils/response';
import { userRepository } from './user.repository';

const createUserBodySchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(255, 'Name is too long'),
  email: z.string().trim().email('Must be a valid email address').max(320, 'Email is too long'),
});

export const userRouter = Router();

userRouter.get(
  '/users',
  asyncHandler(async (_req: Request, res: Response) => {
    const users = await userRepository.findAll();
    sendSuccess(
      res,
      users.map((user) => ({
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: new Date(user.createdAt).toISOString(),
        updatedAt: new Date(user.updatedAt).toISOString(),
      })),
      200,
    );
  }),
);

userRouter.post(
  '/users',
  validate({ body: createUserBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { name, email } = req.body as { name: string; email: string };
    const created = await userRepository.create({ name, email });
    sendSuccess(
      res,
      {
        id: created.id,
        name: created.name,
        email: created.email,
        createdAt: new Date(created.createdAt).toISOString(),
        updatedAt: new Date(created.updatedAt).toISOString(),
      },
      201,
    );
  }),
);
