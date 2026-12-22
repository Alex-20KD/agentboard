import { z } from 'zod';

export const uuidSchema = z.uuid();

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(200),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(20).max(200),
  password: z.string().min(8).max(200),
});

export const verifyEmailSchema = z.object({
  token: z.string().trim().min(20).max(200),
});

export const createBoardSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullish(),
});

export const updateBoardSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).nullable().optional(),
  })
  .refine((data) => data.name !== undefined || data.description !== undefined, {
    message: 'At least one field is required',
  });

export const createColumnSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export const updateColumnSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export const prioritySchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);

export const createTaskSchema = z.object({
  columnId: uuidSchema,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullish(),
  priority: prioritySchema.optional(),
  assigneeId: uuidSchema.nullish(),
});

export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    priority: prioritySchema.optional(),
    assigneeId: uuidSchema.nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'At least one field is required' });

export const moveTaskSchema = z.object({
  columnId: uuidSchema,
  index: z.number().int().min(0),
});

export const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

export const createAgentSchema = z.object({
  name: z.string().trim().min(1, 'Agent name is required').max(60),
});
