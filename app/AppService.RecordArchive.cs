using System.Text.Json.Nodes;

namespace StudentProgress;

public sealed partial class AppService
{
    // Keep active collections authoritative for the board, reminders, mobile and assistant.
    // The archive is separate from task deletion: restoring a scope must never undo a deletion.
    static int ReservedIndex(int visibleIndex, IEnumerable<int> reserved)
    {
        foreach (var slot in reserved.Where(i => i >= 0).Order())
            if (slot <= visibleIndex) visibleIndex++;
        return visibleIndex;
    }

    static int VisibleIndex(int slot, int count, IEnumerable<int> reserved) =>
        slot < 0 ? count : Math.Clamp(slot - reserved.Count(i => i >= 0 && i < slot), 0, count);

    void MoveToArchive(string active, string archive, JsonObject row)
    {
        var index = Arr(active).IndexOf(row);
        row["archiveIndex"] = ReservedIndex(index, Rows(archive).Select(r => I(r, "archiveIndex", -1)));
        Arr(active).RemoveAt(index);
        Arr(archive).Add(row);
    }

    void MoveFromArchive(string active, string archive, JsonObject row)
    {
        Arr(archive).Remove(row);
        var index = VisibleIndex(I(row, "archiveIndex", -1), Arr(active).Count, Rows(archive).Select(r => I(r, "archiveIndex", -1)));
        row.Remove("archiveIndex");
        Arr(active).Insert(index, row);
    }

    // Remember only the removed assignment on its own row. Edits to the project, other
    // members, and shared tasks while this member is away survive either restore order.
    void SetAssignedMemberArchived(string id, bool archived)
    {
        foreach (var key in new[] { "projects", "archivedProjects", "tasks", "archivedTasks", "deletedTasks" })
        foreach (var row in Rows(key))
        {
            if (row["studentIds"] is not JsonArray members) continue;
            var hidden = row["archivedAssignments"] as JsonObject;
            var member = members.FirstOrDefault(n => n?.GetValue<string>() == id);
            if (archived)
            {
                if (member == null) continue;
                if (hidden == null) row["archivedAssignments"] = hidden = new JsonObject();
                var index = members.IndexOf(member);
                hidden[id] = ReservedIndex(index, hidden.Select(x => I(hidden, x.Key, -1)));
                members.RemoveAt(index);
            }
            else if (hidden != null && hidden.ContainsKey(id))
            {
                var slot = I(hidden, id, -1);
                hidden.Remove(id);
                if (member == null) members.Insert(VisibleIndex(slot, members.Count, hidden.Select(x => I(hidden, x.Key, -1))), id);
                if (hidden.Count == 0) row.Remove("archivedAssignments");
            }
        }
    }

    static bool OwnsAlarm(JsonObject alarm, string type, string id) =>
        S(alarm, "scopeType") == type && S(alarm, type == "student" ? "studentId" : "projectId") == id;

    (string Type, string Id) ArchiveRecord(string action, string id)
    {
        bool student = action.StartsWith("student.", StringComparison.Ordinal);
        var type = student ? "student" : "project";
        var record = Scope(type, id);
        var archivedKey = student ? "archivedStudents" : "archivedProjects";
        if (Rows(archivedKey).Any(row => S(row, "id") == id)) throw new InvalidOperationException("该记录已归档。");
        MoveToArchive(student ? "students" : "projects", archivedKey, record);
        record["archivedAt"] = Now();
        if (action == "student.delete") record["deletedAt"] = S(record, "archivedAt"); // v16 client
        record["summaryStatus"] = "idle";
        record["summaryError"] = "";
        if (student)
        {
            var settings = (JsonObject)state["settings"]!;
            if (S(settings, "currentStudentId") == id)
            {
                record["wasCurrentUser"] = true;
                settings.Remove("currentStudentId");
            }
            SetAssignedMemberArchived(id, true);
        }
        foreach (var task in Rows("tasks").Where(t => student
            ? t["archivedAssignments"]?[id] != null && S(t, "projectId").Length == 0 && !HasActiveTaskScope(t)
            : S(t, "projectId") == id).ToList())
            MoveToArchive("tasks", "archivedTasks", task);
        foreach (var alarm in Rows("alarms").Where(a => OwnsAlarm(a, type, id)).ToList())
            MoveToArchive("alarms", "archivedAlarms", alarm);
        return (type, id);
    }

    void RestoreRecord(string action, string id)
    {
        bool student = action == "student.restore";
        var type = student ? "student" : "project";
        var archivedKey = student ? "archivedStudents" : "archivedProjects";
        var record = Find(archivedKey, id);
        if (ScopeExists(type, id)) throw new InvalidOperationException("列表中已有这条记录，请刷新后重试。");
        MoveFromArchive(student ? "students" : "projects", archivedKey, record);
        record.Remove("archivedAt");
        record.Remove("deletedAt");
        var now = DateTimeOffset.Now;
        if (student)
        {
            SetAssignedMemberArchived(id, false);
            var settings = (JsonObject)state["settings"]!;
            if (B(record, "wasCurrentUser") && S(settings, "currentStudentId").Length == 0)
                settings["currentStudentId"] = id;
            record.Remove("wasCurrentUser");
            AdvanceStudentGrades(state, now);
        }
        foreach (var task in Rows("archivedTasks").Where(t => student
            ? S(t, "projectId").Length == 0 && TaskInScope(t, type, id)
            : S(t, "projectId") == id).ToList())
            MoveFromArchive("tasks", "archivedTasks", task);
        foreach (var alarm in Rows("archivedAlarms").Where(a => OwnsAlarm(a, type, id)).ToList())
        {
            // Resume at the next occurrence, never deliver a backlog after restoration.
            if (B(alarm, "enabled") && DateTimeOffset.TryParse(S(alarm, "when"), out var when) && when <= now)
            {
                if (S(alarm, "repeat", "once") == "once") alarm["enabled"] = false;
                else AdvanceRecurringAlarm(alarm, now);
            }
            MoveFromArchive("alarms", "archivedAlarms", alarm);
        }
    }
}
