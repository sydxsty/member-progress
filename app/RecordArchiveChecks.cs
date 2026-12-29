using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace StudentProgress;

internal static class RecordArchiveChecks
{
    internal static int Run(string directory)
    {
        if (Directory.Exists(directory) && Directory.EnumerateFileSystemEntries(directory).Any()) return 1;
        Directory.CreateDirectory(directory);
        var checks = new List<string>();
        string? error = null;
        try { Verify(directory, checks).GetAwaiter().GetResult(); }
        catch (Exception ex) { error = ex.ToString(); }
        File.WriteAllText(Path.Combine(directory, "v17-result.json"),
            JsonSerializer.Serialize(new { ok = error == null, checks, error, liveApiCalls = 0 },
                new JsonSerializerOptions { WriteIndented = true }));
        return error == null ? 0 : 1;
    }

    static async Task Verify(string directory, List<string> checks)
    {
        var root = Path.Combine(directory, "data");
        Directory.CreateDirectory(root);
        File.WriteAllText(Path.Combine(root, "initialized"), "1");
        File.WriteAllText(Path.Combine(root, "state.json"), """
            {"schemaVersion":1,"students":[],"projects":[],"tasks":[],"messages":[],"alarms":[],
             "archivedStudents":[{"id":"legacy","name":"旧版成员","deletedAt":"2025-01-02T03:04:05+08:00"}]}
            """);
        JsonObject P(object value) => JsonSerializer.SerializeToNode(value)!.AsObject();
        void Check(bool ok, string name)
        {
            if (!ok) throw new InvalidOperationException(name);
            checks.Add(name);
        }
        var backup = Path.Combine(directory, "backup.zip");
        string a,b,c,p,t,removed,attachment,original;
        var now = DateTimeOffset.Now;
        using (var app = new AppService(root))
        {
            Task<JsonNode?> Do(string action, object value) => app.HandleAsync(action, P(value));
            JsonArray Rows(string key) => app.Snapshot()[key]!.AsArray();
            string Last(string key) => Rows(key).Last()!["id"]!.GetValue<string>();
            async Task Reject(string action, object value)
            {
                var before = app.Snapshot().ToJsonString();
                bool failed = false;
                try { await Do(action, value); } catch (InvalidOperationException) { failed = true; }
                Check(failed && app.Snapshot().ToJsonString() == before, "reject_" + action);
            }
            Check(Rows("archivedProjects").Count == 0 && Rows("archivedStudents").Count == 1, "legacy_state_loads");
            await Do("student.restore", new { id="legacy" });
            Check(Last("students") == "legacy" && Rows("students")[0]!["deletedAt"] == null, "legacy_profile_restores_without_messages");
            await Do("student.save", new { name="甲", grade="研二", bio="研究主题", tags=new[]{"重点"} }); a=Last("students");
            await Do("student.save", new { name="乙" }); b=Last("students");
            await Do("student.save", new { name="丙" }); c=Last("students");
            await Do("settings.save", new { currentStudentId=a });
            await Do("project.save", new { name="共同项目", studentIds=new[]{a,b,c} }); p=Last("projects");
            await Do("project.save", new { name="无任务项目", studentIds=new[]{b,c} }); var other=Last("projects");
            await Do("project.archive", new { id=other });
            Check(Last("archivedProjects")==other && Rows("projects").Count==1, "empty_project_can_archive");
            await Do("project.restore", new { id=other });
            await Do("task.add", new { scopeType="student", scopeId=a, title="个人任务", start="2027-01-01", due="2027-01-10" });
            await Do("task.toggle", new { id=Last("tasks") });
            await Do("task.add", new { scopeType="project", scopeId=p, title="共享任务", tags=new[]{"跟进"} }); t=Last("tasks");
            await Do("task.add", new { scopeType="student", scopeId=c, title="不受影响" });
            await Do("task.add", new { scopeType="project", scopeId=p, title="本来已删除" }); removed=Last("tasks");
            await Do("task.delete", new { id=removed });
            await Do("alarm.save", new { scopeType="global", title="全局", when=now.AddDays(2) });
            await Do("alarm.save", new { scopeType="student", studentId=a, title="个人", when=now.AddDays(1) });
            await Do("alarm.save", new { scopeType="project", projectId=p, title="项目", when=now.AddHours(1), repeat="weekly" });
            await Do("alarm.save", new { scopeType="student", studentId=b, title="暂停", when=now.AddDays(3), enabled=false });
            await Do("chat.send", new { scopeType="project", scopeId=p, text="历史记录",
                files=new[]{new {name="材料.txt", mime="text/plain", dataBase64=Convert.ToBase64String(Encoding.UTF8.GetBytes("附件正文"))}} });
            attachment=Rows("messages")[0]!["attachments"]![0]!["id"]!.GetValue<string>();
            original=Rows("students").ToJsonString();
            await Do("student.archive", new { id=a });
            var member=app.Snapshot();
            Check(Last("archivedStudents")==a && member["settings"]!["currentStudentId"]==null &&
                Rows("tasks").Count==2 && Rows("alarms").Count==3, "personal_scope_paused_current_user_cleared");
            Check(Rows("projects")[0]!["studentIds"]!.ToJsonString()==new JsonArray(b,c).ToJsonString() &&
                Rows("tasks")[0]!["studentIds"]!.ToJsonString()==new JsonArray(b,c).ToJsonString(), "shared_task_stays_for_others");
            Check(!member.ToJsonString().Contains("archivedAssignments") && !member.ContainsKey("archivedTasks"), "private_state_not_in_snapshot");
            await Do("task.update",new {id=t,title="团队改名"});
            await Do("project.save",new {id=p,name="改名后的项目",studentIds=new[]{b,c}});
            await Do("project.archive",new {id=p});
            Check(Rows("projects").Count==1 && Rows("tasks").Count==1 && Rows("alarms").Count==2 &&
                Rows("students").Count==3, "project_hidden_without_archiving_members");
            await Reject("project.save", new {id=p,name="覆盖"});
            await Reject("project.archive", new {id=p});
            await Reject("task.toggle", new {id=t});
            await Reject("task.restore", new {id=removed});
            await Reject("alarm.save", new {scopeType="project",projectId=p,when=now,title="拒绝"});
            await Reject("task.add", new {scopeType="student",scopeId=a,title="拒绝"});
            await Reject("chat.send", new {scopeType="project",scopeId=p,text="拒绝"});
            var mobile=app.MobileSnapshot();
            Check(mobile["tasks"]!.AsArray().Count==1 && mobile["messages"]!.AsArray().Count==0 &&
                mobile["projects"]!.AsArray().Count==1 && mobile["alarms"]!.AsArray().Count==2, "mobile_filters_archived_scopes");
            Check(app.MobileReminderPlan(now)["occurrences"]!.AsArray().All(x=>x!["scopeType"]!.GetValue<string>()=="global"), "mobile_plan_suppresses_paused_alarms");
            var polled=await Do("reminder.poll",new {now=now.AddHours(2)});
            Check(polled!.AsArray().Count==0, "windows_does_not_notify_for_archived_project");
            var context=app.BuildAssistantContext(P(new {references=new[]{new {scopeType="project",scopeId=p}}}));
            Check(context["tasks"]!.AsArray().Count==1 && context["referencedArchives"]![0]!["archived"]!.GetValue<bool>() &&
                context["referencedArchives"]![0]!["messages"]!.AsArray().Count==1, "history_readable_separate_from_active_tasks");
            var info=await app.ReadAssistantDataAsync("app.projects",P(new {status="archived"}),directory,CancellationToken.None);
            Check(info["total"]!.GetValue<int>()==1 && info["items"]![0]!["id"]!.GetValue<string>()==p, "project_status_filter");
            await Do("student.archive",new {id=b});
            await Do("backup.export",new {path=backup});
            await Do("project.restore",new {id=p});
            Check(Rows("tasks")[0]!["studentIds"]!.ToJsonString()==new JsonArray(c).ToJsonString(), "project_restore_keeps_archived_members_hidden");
            await Do("backup.import",new {path=backup});
            Check(Rows("archivedStudents").Count==2 && Last("archivedProjects")==p && Rows("tasks").Count==1, "backup_restores_archived_state");
        }
        using (var app = new AppService(root))
        {
            Task<JsonNode?> Do(string action, object value) => app.HandleAsync(action, P(value));
            await Do("student.restore",new {id=a});
            var interim=app.Snapshot();
            Check(interim["tasks"]!.AsArray().Count==2 && interim["projects"]!.AsArray().Count==1 &&
                interim["settings"]!["currentStudentId"]!.GetValue<string>()==a, "reopen_restore_personal_without_reviving_project");
            await Do("project.restore",new {id=p});
            await Do("student.restore",new {id=b});
            var view=app.Snapshot();
            Check(view["students"]!.ToJsonString()==original && view["projects"]![0]!["studentIds"]!.ToJsonString()==new JsonArray(a,b,c).ToJsonString(), "member_order_and_project_links_restored");
            Check(view["tasks"]!.AsArray().Count==3 && view["tasks"]![0]!["done"]!.GetValue<bool>() &&
                view["tasks"]![1]!["title"]!.GetValue<string>()=="团队改名" && view["tasks"]![1]!["studentIds"]!.ToJsonString()==new JsonArray(a,b,c).ToJsonString(), "completion_shared_edits_and_assignments_preserved_deleted_task_stays_deleted");
            Check(view["alarms"]!.AsArray().Count==4 && !view["alarms"]![3]!["enabled"]!.GetValue<bool>() &&
                view["messages"]!.AsArray().Count==1 && File.ReadAllText(app.ResolveAttachment(attachment)!)=="附件正文", "reminder_states_and_attachment_survive_round_trip");
            await Do("alarm.save",new {scopeType="project",projectId=p,title="过期单次",when=now.AddDays(-1)});
            await Do("alarm.save",new {scopeType="project",projectId=p,title="过期重复",when=now.AddMonths(-2),repeat="monthly"});
            await Do("project.archive",new {id=p});
            await Do("student.archive",new {id=a});
            await Do("settings.save",new {currentStudentId=c});
            await Do("project.restore",new {id=p});
            await Do("student.restore",new {id=a});
            view=app.Snapshot();
            Check(!view["alarms"]![4]!["enabled"]!.GetValue<bool>() &&
                DateTimeOffset.Parse(view["alarms"]![5]!["when"]!.GetValue<string>())>now, "no_backlog_and_recurring_resumes");
            Check(view["settings"]!["currentStudentId"]!.GetValue<string>()==c, "new_current_user_not_overwritten");
            var before=view.ToJsonString();bool failed=false;
            using (var locked=new FileStream(Path.Combine(root,"state.tmp"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None))
                try {await Do("project.archive",new {id=p});} catch(IOException){failed=true;}
            Check(failed&&before==app.Snapshot().ToJsonString(), "write_failure_rolls_back_whole_archive");
        }
    }
}
