// Isolated UI acceptance. Never connects to the installed program or its Data folder.
const { chromium }=require('playwright');
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const web=path.resolve(process.argv[2]||'app/web'),output=path.resolve(process.argv[3]||'artifacts/ui-check');
fs.mkdirSync(output,{recursive:true});
const results=[],errors=[];
function check(condition,label,extra=''){
  assert.ok(condition,label+' '+JSON.stringify(extra));results.push(label);
}
function monitor(page){page.on('pageerror',err=>errors.push(err.stack));page.setDefaultTimeout(4500);}
async function screenshot(page,name){await page.screenshot({path:path.join(output,name+'.png')});}
const snap=async (page,phone=false)=>page.evaluate(mobile=>{
  const box=document.querySelector(mobile?'.gantt-dates':'.gantt-scroll');
  const dates=[...document.querySelectorAll(mobile?'.gantt-date':'.date-cell')];
  const today=dates.find(d=>d.classList.contains('today'));
  const boxRect=box.getBoundingClientRect();
  const first=dates.find(d=>d.getBoundingClientRect().right>boxRect.left+1);
  const marker=document.querySelector(mobile?'.gantt-name':'.student-row');
  const lane=document.querySelector(mobile?'.gantt-track':'.timeline-row');
  return {first:dates[0].dataset.date,last:dates.at(-1).dataset.date,count:dates.length,
    today:today.dataset.date,todayIndex:dates.indexOf(today),todayX:today.getBoundingClientRect().x-boxRect.left,
    left:box.scrollLeft,visible:first?.dataset.date,top:box.scrollTop,max:box.scrollWidth-box.clientWidth,
    col:today.getBoundingClientRect().width,viewport:box.clientWidth,
    rowError:Math.abs(marker.getBoundingClientRect().top-lane.getBoundingClientRect().top)};
},phone);
async function edgeCheck(page,mobile=false){
  const prefix=mobile?'mobile_':'desktop_',sel=mobile?'.gantt-dates':'.gantt-scroll';
  const base=await snap(page,mobile);
  check(base.count===47&&base.first==='2026-12-13'&&base.last==='2027-01-28'&&base.todayIndex===15,prefix+'initial_window',base);
  check(base.todayX>=0&&base.todayX<base.viewport&&base.rowError<1,prefix+'today_visible_row_alignment',base);
  for(const [direction,n,limit] of [[-1,1,'2026-12-06'],[-1,2,'2026-11-29'],[1,3,'2027-02-04'],[1,4,'2027-02-11']]){
    const before=await snap(page,mobile);
    await page.locator(sel).evaluate((b,d)=>b.scrollLeft=d<0?0:b.scrollWidth,direction);
    await page.waitForTimeout(210);
    const added=await snap(page,mobile);
    check(added.count===base.count+7*n&&(direction<0?added.first:added.last)===limit,prefix+'week_'+n,added);
    check(Math.abs(added.left-(direction<0?7*added.col:before.max))<1.6&&added.rowError<1,prefix+'anchor_'+n,added);
    if(!mobile&&n===1){
      check(await page.locator('button[data-action="edit-task"]').filter({hasText:'向前补列'}).count()===1,prefix+'old_task_enters_on_extension');
      check(await page.locator('.timeline-reminder[title*="前一周提醒"]').count()===1,prefix+'early_reminder_on_extension');
    }
    if(!mobile&&n===3)check(await page.locator('button[data-action="edit-task"]').filter({hasText:'向后补列'}).count()===1,prefix+'future_task_enters_on_extension');
  }
  await page.locator(mobile?'[data-action="range"][data-days="0"]':'[data-action="today"]').click();
  await page.waitForTimeout(140);const reset=await snap(page,mobile);
  check(reset.count===base.count&&reset.first===base.first&&reset.last===base.last&&Math.abs(reset.left-base.left)<1,prefix+'today_reset',reset);
}
async function desktop(browser){
  const page=await browser.newPage({viewport:{width:1440,height:920},timezoneId:'Asia/Shanghai'});monitor(page);
  await page.clock.install({time:new Date('2026-12-28T10:00:00+08:00')});
  await page.goto(pathToFileURL(path.join(web,'index.html')).href);
  await page.waitForSelector('[data-action="new-student"]');
  const dates=await page.evaluate(()=>['2027-01-31','2028-01-31','2028-02-29','2026-08-31'].map(anchor=>window.GanttLayout.initialRange(anchor)));
  check(dates.map(d=>d.end).join(',')==='2027-02-28,2028-02-29,2028-03-29,2026-09-30','month_end_leap_day_clamping',dates);
  const phoneData=await page.evaluate(async()=>{
    const handle=window.PreviewAdapter.handle;
    for(const [index,name] of ['林晓','周航','陈宁','唐悦','王琪','吴晨','赵博','韩雪','陆星','方远','刘萱','杨光','王浩','杜洋','周恒','李佳','许扬','郑怡','田蕾','张磊','马晓','林凡'].entries()){
      const state=await handle('student.save',{name,grade:['研一','博二','研二'][index%3],tags:index%3?['项目组']:['联培'],bio:'数据组织与管理'});
      await handle('student.patch',{id:state.students.at(-1).id,field:'currentSummary',value:['复核对照实验，整理本轮结果','准备下次项目讨论','校对结题材料并补充数据说明','确认样本范围，更新进度表','准备会议纪要','测试导入流程'][index%6]});
    }
    const people=(await handle('app.get')).students.map(s=>s.id);
    const project=(await handle('project.save',{name:'数据平台',studentIds:people.slice(0,4)})).projects[0];
    await handle('project.save',{name:'实验室周会',studentIds:people.slice(3,8)});
    await handle('project.save',{name:'空项目',studentIds:[]});
    const add=(n,title,start,due)=>handle('task.add',{scopeType:'student',scopeId:people[n],title,start,due});
    await add(0,'论文初稿','2026-12-26','2026-12-30');
    await add(0,'结果复核','2026-12-29','2027-01-03');
    await add(0,'向前补列','2026-12-07','2026-12-09');
    await add(0,'向后补列','2027-01-31','2027-02-03');
    await add(1,'长周期','2026-01-01','2026-12-26');
    await add(2,'跨年任务','2026-12-29','2027-12-31');
    await add(2,'不该显示','2032-01-01','2032-02-01');
    await add(3,'周报总结','2026-12-24','2026-12-28');
    await add(5,'提交材料','2026-12-25','2027-01-01');
    await handle('task.add',{scopeType:'project',scopeId:project.id,title:'接口联调',start:'2026-12-28',due:'2026-12-31'});
    await handle('alarm.save',{scopeType:'student',studentId:people[0],title:'前一周提醒',when:'2026-12-07T08:30:00+08:00'});
    await handle('alarm.save',{scopeType:'student',studentId:people[0],title:'组内讨论',when:'2026-12-28T14:30:00+08:00'});
    await handle('alarm.save',{scopeType:'project',projectId:project.id,title:'进度核对',when:'2026-12-30T16:00:00+08:00',repeat:'weekly'});
    await handle('alarm.save',{scopeType:'global',title:'远期提醒',when:'2042-06-01T10:30:00+08:00'});
    await handle('chat.send',{scopeType:'student',scopeId:people[0],text:'旧版历史资料，保留原文。'});
    return handle('app.get');
  });
  const click=a=>page.locator('[data-action="'+a+'"]').first().click();
  const nav=v=>page.locator('[data-view="'+v+'"]').click();
  const exists=async sel=>(await page.locator(sel).count())>0;
  await click('new-student');
  await page.locator('#field-name').fill('待归档成员');
  check(!await exists('[data-action="archive-record"]'),'no_archive_in_new_member');
  await page.locator('form[data-form="student"] button[type="submit"]').click();
  await page.waitForSelector('.gantt-scroll');
  await screenshot(page,'gantt');
  check(!await exists('[data-action="archive-record"], [data-action="archive-task"],[data-action="archive"]'),'no_first_level_archive');
  check(!await exists('.task-bar[title*="不该显示"]')&&await exists('.task-bar.continues-left')&&await exists('.task-bar.continues-right'),'far_tasks_filtered_spanning_tasks_clipped');
  await edgeCheck(page);
  await page.locator('.gantt-scroll').evaluate(b=>b.scrollTop=213);
  await page.waitForTimeout(130);
  const vertically=await snap(page);
  check(vertically.count===47&&vertically.top===213&&vertically.rowError<1,'vertical_scroll_no_extension',vertically);
  await page.locator('.gantt-scroll').evaluate(b=>b.scrollLeft=0);
  await page.waitForTimeout(150);
  const left=await snap(page);
  check(left.top===213&&left.rowError<1&&left.count===54,'vertical_anchor_survives_prepend',left);
  await page.locator('.gantt-scroll').evaluate(b=>b.scrollTop=0);
  await click('today');
  await page.locator('.student-name').first().click();
  await screenshot(page,'member');
  check(await page.locator('.profile-buttons button').innerText()==='归档成员'&&!await exists('#chat-input,[data-tab="archive"],[data-action="delete-student"]'),'profile_archive_replaces_delete');
  await page.locator('[data-tab="tasks"]').click();
  check(!await exists('[data-action="archive-task"]')&&await exists('.simple-task'),'no_task_submit_archive');
  await page.locator('[data-tab="profile"]').click();
  await click('archive-record');await page.keyboard.press('Escape');
  check(await exists('.drawer-profile')&&!await exists('.modal'),'cancel_preserves_member');
  await click('archive-record');await click('confirm-archive');
  await page.waitForSelector('.undo-toast');
  check(!await page.locator('.student-name').filter({hasText:'林晓'}).count()&&await page.locator('.student-row').count()===22,'member_leaves_roster');
  await page.locator('.undo-toast button').click();
  check(await page.locator('.student-name').first().innerText()==='林晓','undo_returns_to_same_row');
  await page.locator('.student-name').last().click();await click('archive-record');await click('confirm-archive');
  await nav('projects');
  check(!await exists('[data-action="archive-record"],[data-action="archive"],[data-action="archive-task"]'),'project_page_no_extra_entry');
  await click('new-project');check(!await exists('[data-action="archive-record"]'),'new_project_no_archive');await click('close-modal');
  await click('edit-project');
  await screenshot(page,'project');
  const projectControl=page.locator('form[data-form="project"] footer button').first();
  check(await projectControl.innerText()==='归档项目'&&await projectControl.getAttribute('type')==='button','archive_project_in_footer');
  await page.locator('#field-name').fill('编辑中的名字');await click('archive-record');await page.keyboard.press('Escape');
  check(await page.locator('#field-name').inputValue()==='编辑中的名字','cancel_preserves_project_draft');
  await page.locator('#field-name').fill('数据平台');
  await click('archive-record');await click('confirm-archive');
  check(await page.locator('.project-item').count()===2,'project_leaves_list');
  await nav('students');check(!await exists('.task-bar[title*="接口联调"],.timeline-reminder[title*="进度核对"],.student-project-chip[title*="数据平台"]'),'project_hidden_on_board');
  await nav('archive');
  check(await page.locator('.archived-record').count()===2&&!(await page.locator('#main').innerText()).includes('旧版历史资料'),'archive_includes_empty_records_only_archived_scopes');
  await screenshot(page,'archived');
  await page.locator('[data-filter="student"]').click();check(await page.locator('.archived-record').count()===1,'member_filter');
  await page.locator('[data-filter="all"]').click();
  const search=page.locator('[data-input="search"]');
  await search.fill('数据');check(await page.locator('.archived-record').count()===1,'archive_search');
  await page.locator('.archived-record [data-action="restore-record"]').first().click();
  await search.fill('');
  await page.locator('.archived-record [data-action="restore-record"]').first().click();
  await nav('students');
  check(await page.locator('.student-row').count()===23&&await exists('.task-bar[title*="接口联调"]')&&await exists('.timeline-reminder[title*="进度核对"]'),'restore_all_on_board');
  await click('settings');await click('materials-list');await click('view-materials');
  check((await page.locator('.chat-messages').innerText()).includes('旧版历史资料')&&!await exists('#chat-input,.message-delete'),'old_history_read_only');
  await click('close-drawer');

  await page.locator('.student-name').first().click();
  check(await page.locator('.drawer-person .profile-name').evaluate(n=>n.clientHeight<38&&n.scrollWidth<=n.clientWidth+1),'drawer_name_one_line');
  await click('close-drawer');
  await click('today');
  const sticky=await page.locator('.task-bar[title*="长周期"] .task-caption').evaluate(n=>{
    const v=n.closest('.gantt-scroll').getBoundingClientRect(),r=n.getBoundingClientRect();
    return {start:r.left-v.left,end:r.right-v.left,width:r.width};
  });
  check(sticky.start>=0&&sticky.width>22,'cross_boundary_task_label_remains_visible',sticky);
  // During a drag, the scroller keeps pointer capture while date cells are replaced.
  const dragTarget=page.locator('.timeline-row').nth(6).locator('.timeline-day[data-date="2026-12-28"]');
  const startBox=await dragTarget.boundingBox();
  await page.mouse.move(startBox.x+12,startBox.y+15);await page.mouse.down();
  await page.mouse.move(startBox.x+48,startBox.y+15,{steps:5});
  await page.locator('.gantt-scroll').evaluate(b=>b.scrollLeft=0);await page.waitForTimeout(140);
  check((await snap(page)).count===54&&await exists('.timeline-selection'),'left_edge_during_drag');
  await page.mouse.up();
  const duringDrag=await page.locator('form[data-form="new-task"]').innerText();
  const underPointer=await page.locator('.date-cell').evaluateAll((cells,x)=>cells.find(c=>c.getBoundingClientRect().left<=x&&c.getBoundingClientRect().right>x).dataset.date,startBox.x+48);
  check(underPointer==='2026-12-18'&&duringDrag.includes('12/18 — 12/28'),'drag_start_date_survives_prepend',duringDrag);
  await page.keyboard.press('Escape');
  await click('today');
  const cell=page.locator('.timeline-row').nth(6).locator('.timeline-day[data-date="2026-12-28"]');
  const center=await cell.boundingBox();
  await page.mouse.click(center.x+15,center.y+12);
  check(await exists('form[data-form="alarm"]')&&await page.locator('[name="when"]').inputValue().then(v=>v.startsWith('2026-12-28')),'click_add_alarm_on_right_date');
  await page.keyboard.press('Escape');
  await page.mouse.move(center.x+15,center.y+10);await page.mouse.down();
  await page.mouse.move(center.x+15+34*2,center.y+10,{steps:10});await page.mouse.up();
  const taskForm=page.locator('form[data-form="new-task"]');
  check((await taskForm.innerText()).includes('12/28 — 12/30'),'drag_new_task_range');
  await taskForm.locator('#field-title').fill('拖动验证任务');
  await taskForm.locator('button[type="submit"]').click();await page.waitForTimeout(90);
  const bar=page.locator('.task-bar[title*="拖动验证任务"]');
  const shift=async(loc,delta)=>{
    const r=await loc.boundingBox();const x=r.x+r.width/2,y=r.y+r.height/2;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+delta,y,{steps:10});await page.mouse.up();
    await page.waitForTimeout(100);
  };
  await shift(bar.locator('.task-title'),34);
  check((await bar.getAttribute('title')).includes('2026-12-29 — 2026-12-31'),'drag_existing_task');
  await shift(bar.locator('.task-resize.end'),34);
  check((await bar.getAttribute('title')).includes('2026-12-29 — 2027-01-01'),'resize_existing_task');
  await page.waitForTimeout(370);await bar.locator('.task-check').click();
  check((await bar.getAttribute('class')).includes('done'),'task_check_still_works');
  const scroll=page.locator('.gantt-scroll');
  const body=await scroll.boundingBox();
  await page.mouse.move(body.x+200,body.y+200);await page.keyboard.down('Control');
  await page.mouse.wheel(0,-180);await page.keyboard.up('Control');await page.waitForTimeout(170);
  const zoomed=await snap(page);
  check(zoomed.col>34&&zoomed.count===47&&Math.abs((zoomed.left+200)/zoomed.col-17)<0.3,'ctrl_wheel_zoom_no_extension',zoomed);
  await scroll.evaluate(el=>el.scrollLeft=0);await page.waitForTimeout(120);
  const zleft=await snap(page);check(zleft.count===54&&Math.abs(zleft.left-zleft.col*7)<1.5,'fractional_prepend_width',zleft);
  await click('today');
  await page.mouse.move(body.x+180,body.y+40);await page.keyboard.down('Shift');
  const preShift=await snap(page);await page.mouse.wheel(0,120);await page.keyboard.up('Shift');await page.waitForTimeout(130);
  const postShift=await snap(page);
  check(postShift.left>preShift.left&&postShift.top===preShift.top,'shift_wheel_horizontal');
  await page.setViewportSize({width:960,height:660});await page.waitForTimeout(240);
  await click('today');await screenshot(page,'narrow');
  const narrow=await snap(page);
  check(narrow.todayX>=0&&narrow.todayX<narrow.viewport&&narrow.count===47&&narrow.rowError<1,'compact_window_columns_align',narrow);
  await nav('projects');await click('edit-project');
  check(await page.locator('.archive-record-button').evaluate(n=>n.getBoundingClientRect().bottom<window.innerHeight),'project_footer_visible_small_window');
  await page.close();
  return phoneData;
}

async function mobile(browser,data){
  const page=await browser.newPage({viewport:{width:398,height:832},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});monitor(page);
  await page.clock.setFixedTime(new Date('2026-12-28T10:00:00+08:00'));
  await page.route('https://mobile.example/logo.png',route=>route.fulfill({path:path.join(web,'logo.png')}));
  await page.setContent('<base href="https://mobile.example/"><div id="app"></div><div id="sheet-root"></div><div id="toast"></div><meta name="viewport" content="width=device-width, initial-scale=1">');
  await page.addStyleTag({path:path.join(web,'mobile/mobile.css')});
  await page.evaluate(fixture=>{
    window.MobileNative={request(id,method,url){
      if(url.includes('changes'))return;
      queueMicrotask(()=>window.MobileNativeResult(id,200,JSON.stringify(url.endsWith('/state')?fixture:{messages:[],version:'1'})));
    }};
  },data);
  await page.addScriptTag({path:path.join(web,'gantt.js')});
  await page.addScriptTag({path:path.join(web,'mobile/mobile.js')});
  await page.locator('[data-action="member-page"][data-page="1"]').click();
  await page.waitForTimeout(430);
  await screenshot(page,'mobile');
  await edgeCheck(page,true);
  await page.locator('.gantt-name').first().click();
  check(await page.locator('.detail .task-row').count()>0&&await page.locator('.detail [data-tab="archive"],.detail [data-action="submit-task"],.detail [data-action="send-archive"]').count()===0,'mobile_member_tasks_without_archive');
  await page.locator('[data-action="close-detail"]').click();
  await page.locator('[data-action="member-page"][data-page="0"]').click();
  await page.waitForTimeout(480);await page.locator('.member-projects button').first().click();
  check(await page.locator('.detail .task-row').count()>0&&!((await page.locator('.detail').innerText()).includes('归档')),'mobile_project_tasks_without_archive');
  await page.close();
}

(async()=>{
 const options={headless:true};if(process.env.EDGE_PATH)options.executablePath=process.env.EDGE_PATH;
 const browser=await chromium.launch(options);
 try{
  const data=await desktop(browser);
  await mobile(browser,data);
  check(!errors.length,'no_ui_errors',errors);
  console.log(results.length+' UI checks passed');
 }catch(e){console.error(e.message,e.stack,errors,results.slice(-3));process.exitCode=1;for(const p of browser.contexts().flatMap(c=>c.pages()))await screenshot(p,'error').catch(()=>{});}
 finally{fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:!process.exitCode,results,errors},null,2));await browser.close();}
})();
