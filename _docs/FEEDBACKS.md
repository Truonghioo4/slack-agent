1. [x] khi trigger mention @elon thì bot cần react message đó với icon :eyes:
khi bot đang processing/xử lý/chay
   → done 2026-07-27: 👀 gắn ngay khi nhận event, giữ suốt quá trình, mỗi nhánh
     kết thúc mới gỡ và đóng bằng reaction riêng (✅ executed / 📌 tracked /
     ❓ chờ deadline / 🙈 ignored). Trước đó dùng ⏳ và luồng IGNORE im hoàn toàn
     nên nhìn không khác gì bot chết.

2. [] khi nhận tôi mention mà là dạng task làm gì đó thì cần phản hồi khi làm xong. VD:
- Tạo Google Event -> Invite và báo hoàn thành.
- Follow up theo deadline, nếu người cần follow chưa trả lời thì cần mention (@name) trong thread.

3. [] https://avadaio.slack.com/archives/C05GAAX0HT3/p1785318429243739?thread_ts=1785317735.604109&cid=C05GAAX0HT3 
Nếu Dịch vụ Google như gmail, calader, thì dùng Bot service account private/san-bot-readonly-sam-ceo.json
