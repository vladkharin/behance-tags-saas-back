import { httpFailure } from './behance-response';
import { ScraperService } from './scraper.service';
import { AnalysisStatus } from '@prisma/client';

describe('Analysis outcomes and recovery', () => {
  let prisma: any;
  let queue: any;
  let service: ScraperService;
  const project = () => ({ id: 'p1', behanceId: '123', userId: 'u1',
    lastAnalyzedAt: new Date('2026-11-01'), user: { plan: 'PRO_STREAM', tagBalance: 50 },
    tags: [{ tag: { name: 'design' }, tagId: 't1', currentRank: 4 }] });

  const createTags = jest.fn();
  beforeEach(() => {
    prisma = { productEvent: { createMany: jest.fn() },
      project: { findUnique: jest.fn().mockResolvedValue(project()), findFirst: jest.fn().mockResolvedValue(project()),
        update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      tag: {
        createMany: createTags.mockReset(),
        findMany: jest.fn().mockResolvedValue([{ id: 't1', name: 'design' }]),
      },
      projectTag: { upsert: jest.fn() },
      tagPositionHistory: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
    };
    prisma.$transaction = jest.fn(callback => callback(prisma));
    queue = { add: jest.fn(), getJobs: jest.fn().mockResolvedValue([]) };
    service = new ScraperService(prisma, {} as any, queue);
  });
  afterEach(() => jest.useRealTimers());

  it('matches both measurement times to the same tag even for two scans on the same UTC day', async () => {
    const current = new Date('2026-12-01T22:00:00Z');
    const previous = new Date('2026-12-01T20:00:00Z');
    const db = prisma as { tagPositionHistory: { findMany: jest.Mock } };
    db.tagPositionHistory.findMany.mockResolvedValue([
      { tagId: 't1', rank: 4, createdAt: current },
      { tagId: 't2', rank: 5, createdAt: current },
      { tagId: 't1', rank: 1, createdAt: previous },
      { tagId: 't1', rank: 8, createdAt: new Date('2026-11-30') },
    ]);
    const result = await service.getSingleProjectAnalytics('p1', 'u1');
    expect(result.tagsMatrix[0]).toMatchObject({
      currentRank: 4,
      previousRank: 1,
      rankDelta: -3,
      checkedAt: current,
      previousCheckedAt: previous,
    });
  });

  it('does not fabricate a current history point from an old rank', async () => {
    const history = await service.getProjectAnalyticsHistory('p1', 'u1');
    expect(history.analytics).toEqual({});
  });

  it('releases orphaned tasks but preserves resumable BullMQ jobs', async () => {
    queue.getJobs.mockResolvedValue([{ data: { projectId: 'live' } }]);
    await service.onApplicationBootstrap();
    expect(queue.getJobs).toHaveBeenCalledWith(
      expect.arrayContaining(['active', 'waiting', 'paused', 'delayed', 'prioritized']),
    );
    expect(prisma.project.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { analysisStatus: { in: ['PENDING', 'PROCESSING'] }, id: { notIn: ['live'] } },
      data: expect.objectContaining({ analysisStatus: 'FAILED' }),
    }));
  });

  it('checks the full tag cost before queueing', async () => {
    prisma.project.findFirst.mockResolvedValue({ ...project(), user: { plan: 'PRO_STREAM', tagBalance: 1 } });
    await expect(service.queueProjectAnalysis('p1', 'u1', ['new tag'])).rejects.toThrow('Недостаточно проверок');
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('never exposes internal user fields through project details', async () => {
    prisma.project.findFirst.mockResolvedValue({ ...project(), title: 'Design', url: '',
      user: { plan: 'PRO_STREAM', tagBalance: 50, passwordHash: 'secret', verificationCode: '123456' } });
    const details = await service.getSingleProjectAnalytics('p1', 'u1');
    expect(details.activeProject).not.toHaveProperty('user');
    expect(JSON.stringify(details)).not.toContain('secret');
  });

  function mockBrowser(fails: boolean, httpStatus = 200) {
    const page = { goto: jest.fn().mockResolvedValue({ ok: () => httpStatus >= 200 && httpStatus < 300, status: () => httpStatus }), cookies: jest.fn().mockResolvedValue([{ name: 'bcp', value: 'test-cookie' }]),
      evaluate: jest.fn().mockImplementation(async (fn, ...args) => {
        // Execute the real browser callback against a malformed/valid GraphQL response.
        const previousFetch = global.fetch;
        global.fetch = jest.fn().mockResolvedValue({ ok: !fails, status: fails ? 503 : 200,
          json: async () => fails ? { errors: [{ message: 'denied' }] } : { data: { search: { nodes: [{ id: '123' }] } } } });
        try { return await fn(...args); } finally { global.fetch = previousFetch; }
      }) };
    const browser = { close: jest.fn() };
    jest.spyOn(service as any, 'initBrowser').mockResolvedValue({ page, browser });
    jest.spyOn(service as any, 'fetchProjectStats').mockResolvedValue(null);
    return browser;
  }

  it('does not charge or save ranks when Behance returns an error', async () => {
    jest.useFakeTimers();
    const browser = mockBrowser(true);
    const analysis = service.analyzeProjectPositions('p1');
    await jest.runAllTimersAsync();
    await analysis;
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(prisma.tagPositionHistory.create).not.toHaveBeenCalled();
    expect(prisma.project.update).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ analysisStatus: 'FAILED' }),
    }));
    expect(browser.close).toHaveBeenCalledTimes(3);
  });

  it('charges only after valid results and commits status, date and history in one transaction', async () => {
    jest.useFakeTimers();
    mockBrowser(false);
    const analysis = service.analyzeProjectPositions('p1');
    await jest.runAllTimersAsync();
    await analysis;
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({ where: { id: 'u1', tagBalance: { gte: 1 } }, data: { tagBalance: { decrement: 1 } } });
    expect(prisma.tagPositionHistory.create).toHaveBeenCalledWith({ data: { projectId: 'p1', tagId: 't1', rank: 1 } });
    expect(prisma.project.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: {
      lastAnalyzedAt: expect.any(Date), analysisStatus: 'IDLE', analysisError: null,
    } }));
  });

  it('does not treat a search HTTP 403 after metadata refresh as a rank measurement', async () => {
    jest.useFakeTimers();
    const browser = mockBrowser(false, 403);
    const analysis = service.analyzeProjectPositions('p1');
    await jest.runAllTimersAsync();
    await analysis;
    expect((service as any).fetchProjectStats).toHaveBeenCalledTimes(1);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(prisma.tagPositionHistory.create).not.toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalledTimes(1);
    expect(prisma.project.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ analysisStatus: AnalysisStatus.FAILED }) }));
  });

  it('does not activate or charge unrequested native tags discovered during an analysis', async () => {
    jest.useFakeTimers();
    mockBrowser(false);
    (service as any).fetchProjectStats.mockResolvedValue({ id: '123', name: 'Updated', tags: [{ title: 'new native tag' }], stats: {} });
    const analysis = service.analyzeProjectPositions('p1');
    await jest.runAllTimersAsync();
    await analysis;
    expect(createTags).toHaveBeenCalledTimes(1);
    expect(createTags).toHaveBeenCalledWith({
      data: [{ name: 'design' }],
      skipDuplicates: true,
    });
    expect(prisma.projectTag.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { tagBalance: { decrement: 1 } } }));
    expect(prisma.project.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title: 'Updated' }) }));
  });

  it('queues one billable tag for differently formatted copies', async () => {
    prisma.project.findFirst.mockResolvedValue({ ...project(), user: { plan: 'PRO_STREAM', tagBalance: 1 } });
    await expect(service.queueProjectAnalysis('p1', 'u1', ['# design', ' DESIGN '])).resolves.toMatchObject({ success: true });
    expect(queue.add).toHaveBeenCalledWith('analyze-project', expect.objectContaining({ tags: ['design'] }), expect.anything());
  });

  it('does not charge a successfully completed job again after restart', async () => {
    await service.analyzeProjectPositions('p1', undefined, new Date('2026-10-01').getTime());
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  const selectedProject = () => ({
    ...project(), updatedAt: new Date('2026-02-01'), analysisStatus: AnalysisStatus.IDLE,
    user: { plan: 'FREE', tagBalance: 1 },
    tags: [...project().tags, {tag:{name:'identity'},tagId:'t2',currentRank:2}],
  });

  it('only accepts one concurrent partial scan for the same project revision', async () => {
    const row = selectedProject();
    const db = prisma as {
      project: { findFirst: jest.Mock; updateMany: jest.Mock };
    };
    const jobs = queue as { add: jest.Mock };
    db.project.findFirst.mockResolvedValue(row);
    let status: AnalysisStatus = AnalysisStatus.IDLE;
    db.project.updateMany.mockImplementation(
      ({
        where,
        data,
      }: {
        where: { updatedAt: Date; analysisStatus: { in: AnalysisStatus[] } };
        data: { analysisStatus: AnalysisStatus };
      }) => {
        if (
          !where.analysisStatus.in.includes(status) ||
          where.updatedAt !== row.updatedAt
        )
          return { count: 0 };
        status = data.analysisStatus;
        return { count: 1 };
      },
    );
    const run = () =>
      service.queueProjectAnalysis(
        'p1',
        'u1',
        undefined,
        undefined,
        undefined,
        { selected: ['design'], revision: row.updatedAt.toISOString() },
      );
    const results = await Promise.allSettled([run(), run()]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(jobs.add).toHaveBeenCalledTimes(1);
  });

  it('commits only one result when two projects compete for one remaining check', async () => {
    jest.useFakeTimers();
    mockBrowser(false);
    const db = prisma as {
      project: { findUnique: jest.Mock; update: jest.Mock };
      user: { updateMany: jest.Mock };
      tagPositionHistory: { create: jest.Mock };
    };
    let balance = 1;
    db.project.findUnique.mockImplementation(
      ({ where }: { where: { id: string } }) => ({
        ...project(),
        id: where.id,
        user: { plan: 'PRO_STREAM', tagBalance: balance },
      }),
    );
    db.user.updateMany.mockImplementation(
      ({
        where,
        data,
      }: {
        where: { id: string; tagBalance: { gte: number } };
        data: { tagBalance: { decrement: number } };
      }) => {
        if (where.id !== 'u1' || balance < where.tagBalance.gte)
          return { count: 0 };
        balance -= data.tagBalance.decrement;
        return { count: 1 };
      },
    );
    const both = Promise.all(
      ['p1', 'p2'].map((id) =>
        service.analyzeProjectPositions(
          id,
          undefined,
          Date.UTC(2026, 11, 20),
          true,
        ),
      ),
    );
    await jest.runAllTimersAsync();
    await both;
    expect(db.user.updateMany).toHaveBeenCalledTimes(2);
    expect(balance).toEqual(0);
    expect(db.tagPositionHistory.create).toHaveBeenCalledTimes(1);
    expect(db.project.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          analysisStatus: AnalysisStatus.FAILED,
          analysisError: 'Недостаточно проверок',
        },
      }),
    );
  });

  it('only queues existing unique tags at the revision and cost the owner confirmed', async () => {
    const row = selectedProject();
    prisma.project.findFirst.mockResolvedValue(row);
    const submit = (selected: string[], revision = row.updatedAt.toISOString()) =>
      service.queueProjectAnalysis('p1','u1',undefined,undefined,undefined,{selected,revision});
    for (const bad of [[],['other'],['design','design'],['identity','design']]) {
      await expect(submit(bad)).rejects.toThrow();
    }
    await expect(submit(['design'],'stale')).rejects.toThrow();
    expect(queue.add).not.toHaveBeenCalled();
    await submit(['design']);
    expect(queue.add).toHaveBeenCalledWith('analyze-project',expect.objectContaining({
      partial: {owner:'u1',selected:['design']}, initiatedByUser:true,
    }),expect.objectContaining({timestamp:expect.any(Number)}));
    expect(prisma.project.updateMany.mock.calls[0][0].where).toMatchObject({userId:'u1',updatedAt:row.updatedAt});
    prisma.project.updateMany.mockResolvedValue({count:0});
    await expect(submit(['design'])).rejects.toThrow();
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('preserves the full-scan date, other tags and history on a selected scan, including replay',async()=>{
    jest.useFakeTimers();
    const at = Date.now();
    const row={...selectedProject(),analysisStatus:AnalysisStatus.PENDING,lastAnalysisAttemptAt:new Date(at)};
    prisma.project.findUnique.mockResolvedValue(row);
    prisma.projectTag.updateMany=jest.fn().mockResolvedValue({count:1});
    mockBrowser(false);
    const start=()=>service.analyzeProjectPositions('p1',undefined,at,true,undefined,{owner:'u1',selected:['design']});
    const promise=start();
    await jest.runAllTimersAsync();await promise;
    expect(prisma.projectTag.updateMany).toHaveBeenCalledWith({where:{projectId:'p1',tagId:'t1',isActive:true},data:{currentRank:1}});
    expect(prisma.projectTag.upsert).not.toHaveBeenCalled();
    const completion=prisma.project.updateMany.mock.calls[1][0];
    expect(completion.where.lastAnalysisAttemptAt).toEqual(new Date(at));
    expect(completion.data.lastAnalyzedAt).toBeUndefined();
    expect(prisma.user.updateMany.mock.calls[0][0].data.tagBalance.decrement).toBe(1);
    row.analysisStatus=AnalysisStatus.IDLE;
    await start();
    row.analysisStatus=AnalysisStatus.PENDING;
    row.lastAnalysisAttemptAt=new Date(at+1);
    await start();
    expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.tagPositionHistory.create).toHaveBeenCalledTimes(1);
  });
  it('records a bounded provider diagnosis and stops immediate repeated requests', async()=>{
    jest.useFakeTimers();
    const record = jest.fn();
    const svc=new ScraperService(prisma,{} as any,queue,{record} as any);
    (svc as any).initBrowser=jest.fn().mockRejectedValue(httpFailure('metadata',403));
    await svc.analyzeProjectPositions('p1');
    expect(record.mock.calls[0][3]).toBe('analysis:metadata:403:HTTP_DENIED');
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    prisma.project.findFirst.mockResolvedValue({...project(),analysisError:prisma.project.update.mock.calls.at(-1)[0].data.analysisError,lastAnalysisAttemptAt:new Date()});
    await expect(svc.queueProjectAnalysis('p1','u1')).rejects.toThrow(/Подождите/);
    expect(queue.add).not.toHaveBeenCalled();
    jest.advanceTimersByTime(61000);
    await svc.queueProjectAnalysis('p1','u1');
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});
