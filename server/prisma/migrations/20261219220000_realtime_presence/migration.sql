-- CreateTable
CREATE TABLE "RealtimePresence" (
    "connectionId" TEXT NOT NULL,
    "boardId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "taskId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RealtimePresence_pkey" PRIMARY KEY ("connectionId")
);

-- CreateIndex
CREATE INDEX "RealtimePresence_boardId_idx" ON "RealtimePresence"("boardId");

-- CreateIndex
CREATE INDEX "RealtimePresence_updatedAt_idx" ON "RealtimePresence"("updatedAt");

-- AddForeignKey
ALTER TABLE "RealtimePresence" ADD CONSTRAINT "RealtimePresence_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealtimePresence" ADD CONSTRAINT "RealtimePresence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealtimePresence" ADD CONSTRAINT "RealtimePresence_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;
