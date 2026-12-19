import { beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import { createBoard, newAgent, registerUser, resetDatabase } from './helpers.js';

describe('boards and tasks', () => {
  beforeEach(resetDatabase);

  it('creates a board with default columns and lists it for members only', async () => {
    const owner = newAgent();
    await registerUser(owner, { email: 'owner@example.com' });

    const board = await createBoard(owner, 'Sprint 1');
    expect(board.columns.map((c) => c.name)).toEqual(['To do', 'In progress', 'Done']);

    const list = await owner.get('/api/boards').expect(200);
    expect(list.body.boards).toHaveLength(1);
    expect(list.body.boards[0]).toMatchObject({ id: board.id, name: 'Sprint 1' });

    const stranger = newAgent();
    await registerUser(stranger, { email: 'stranger@example.com' });
    await stranger.get(`/api/boards/${board.id}`).expect(404);
    const emptyList = await stranger.get('/api/boards').expect(200);
    expect(emptyList.body.boards).toHaveLength(0);
  });

  it('requires authentication for board routes', async () => {
    await newAgent().get('/api/boards').expect(401);
  });

  it('creates, updates and moves tasks across columns in order', async () => {
    const owner = newAgent();
    await registerUser(owner);
    const board = await createBoard(owner);
    const [todo, inProgress, done] = board.columns;
    if (!todo || !inProgress || !done) throw new Error('missing columns');

    const createTask = async (title: string, columnId = todo.id) => {
      const res = await owner
        .post(`/api/boards/${board.id}/tasks`)
        .send({ title, columnId, priority: 'HIGH' })
        .expect(201);
      return res.body.task as { id: string; title: string; position: number; columnId: string };
    };

    const a = await createTask('Task A');
    const b = await createTask('Task B');
    const c = await createTask('Task C');

    // Move C to the top of To do.
    await owner.post(`/api/tasks/${c.id}/move`).send({ columnId: todo.id, index: 0 }).expect(200);
    let detail = await owner.get(`/api/boards/${board.id}`).expect(200);
    let todoTasks = detail.body.board.columns.find((col: { id: string }) => col.id === todo.id).tasks;
    expect(todoTasks.map((t: { title: string }) => t.title)).toEqual(['Task C', 'Task A', 'Task B']);

    // Move A to the end of In progress, then B to the top of it.
    await owner.post(`/api/tasks/${a.id}/move`).send({ columnId: inProgress.id, index: 5 }).expect(200);
    await owner.post(`/api/tasks/${b.id}/move`).send({ columnId: inProgress.id, index: 0 }).expect(200);

    detail = await owner.get(`/api/boards/${board.id}`).expect(200);
    todoTasks = detail.body.board.columns.find((col: { id: string }) => col.id === todo.id).tasks;
    const progressTasks = detail.body.board.columns.find(
      (col: { id: string }) => col.id === inProgress.id,
    ).tasks;
    expect(todoTasks.map((t: { title: string }) => t.title)).toEqual(['Task C']);
    expect(progressTasks.map((t: { title: string }) => t.title)).toEqual(['Task B', 'Task A']);

    // Reorder inside In progress: move A above B.
    await owner.post(`/api/tasks/${a.id}/move`).send({ columnId: inProgress.id, index: 0 }).expect(200);
    detail = await owner.get(`/api/boards/${board.id}`).expect(200);
    const reordered = detail.body.board.columns.find(
      (col: { id: string }) => col.id === inProgress.id,
    ).tasks;
    expect(reordered.map((t: { title: string }) => t.title)).toEqual(['Task A', 'Task B']);

    // Update task fields.
    const updated = await owner.patch(`/api/tasks/${b.id}`).send({ title: 'Task B v2', priority: 'LOW' }).expect(200);
    expect(updated.body.task).toMatchObject({ title: 'Task B v2', priority: 'LOW' });

    // Activity log records the story.
    const activity = await owner.get(`/api/boards/${board.id}/activity`).expect(200);
    const actions = activity.body.activities.map((entry: { action: string }) => entry.action);
    expect(actions).toContain('board.created');
    expect(actions).toContain('task.created');
    expect(actions).toContain('task.moved');
    expect(actions).toContain('task.updated');
  });

  it('rejects tasks and moves targeting another board column', async () => {
    const owner = newAgent();
    await registerUser(owner);
    const boardA = await createBoard(owner, 'A');
    const boardB = await createBoard(owner, 'B');
    const colA = boardA.columns[0]!;
    const colB = boardB.columns[0]!;

    await owner
      .post(`/api/boards/${boardA.id}/tasks`)
      .send({ title: 'Wrong column', columnId: colB.id })
      .expect(400);

    const taskRes = await owner
      .post(`/api/boards/${boardA.id}/tasks`)
      .send({ title: 'Task', columnId: colA.id })
      .expect(201);
    await owner
      .post(`/api/tasks/${taskRes.body.task.id}/move`)
      .send({ columnId: colB.id, index: 0 })
      .expect(400);
  });

  it('enforces membership on task operations and owner-only board deletion', async () => {
    const owner = newAgent();
    const { user: ownerUser } = await registerUser(owner, { email: 'owner2@example.com' });
    const board = await createBoard(owner);
    const column = board.columns[0]!;
    const taskRes = await owner
      .post(`/api/boards/${board.id}/tasks`)
      .send({ title: 'Private task', columnId: column.id })
      .expect(201);
    const taskId = taskRes.body.task.id as string;

    const outsider = newAgent();
    await registerUser(outsider, { email: 'outsider@example.com' });
    await outsider.get(`/api/tasks/${taskId}`).expect(404);
    await outsider.patch(`/api/tasks/${taskId}`).send({ title: 'Hacked' }).expect(404);
    await outsider.delete(`/api/tasks/${taskId}`).expect(404);
    await outsider.post(`/api/tasks/${taskId}/comments`).send({ body: 'hi' }).expect(404);

    // Add a regular member: can edit tasks and comment, but cannot delete the board.
    const member = newAgent();
    const { user: memberUser } = await registerUser(member, { email: 'member@example.com' });
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: memberUser.id, role: 'MEMBER' },
    });

    const comment = await member
      .post(`/api/tasks/${taskId}/comments`)
      .send({ body: 'Working on this' })
      .expect(201);
    expect(comment.body.comment).toMatchObject({ body: 'Working on this', author: { id: memberUser.id } });

    await member.patch(`/api/tasks/${taskId}`).send({ assigneeId: memberUser.id }).expect(200);
    const detail = await member.get(`/api/tasks/${taskId}`).expect(200);
    expect(detail.body.task.comments).toHaveLength(1);
    expect(detail.body.task.assignee.id).toBe(memberUser.id);

    await member.delete(`/api/boards/${board.id}`).expect(403);
    await owner.delete(`/api/boards/${board.id}`).expect(204);
    await owner.get(`/api/boards/${board.id}`).expect(404);
    expect(await prisma.task.count()).toBe(0);
    expect(ownerUser.id).toBeTruthy();
  });

  it('adds and renames columns and deletes tasks', async () => {
    const owner = newAgent();
    await registerUser(owner);
    const board = await createBoard(owner);

    const newCol = await owner.post(`/api/boards/${board.id}/columns`).send({ name: 'Review' }).expect(201);
    expect(newCol.body.column.position).toBe(4000);

    const renamed = await owner
      .patch(`/api/boards/${board.id}/columns/${newCol.body.column.id}`)
      .send({ name: 'QA' })
      .expect(200);
    expect(renamed.body.column.name).toBe('QA');

    const task = await owner
      .post(`/api/boards/${board.id}/tasks`)
      .send({ title: 'Temp', columnId: newCol.body.column.id })
      .expect(201);
    await owner.delete(`/api/tasks/${task.body.task.id}`).expect(204);
    await owner.get(`/api/tasks/${task.body.task.id}`).expect(404);

    const boardRes = await newAgent()
      .get(`/api/boards/${board.id}`)
      .set('Authorization', 'Bearer nope')
      .expect(401);
    expect(boardRes.body.error.code).toBe('UNAUTHENTICATED');
  });
});
