1. [x] khi trigger mention @elon thì bot cần react message đó với icon :eyes:
khi bot đang processing/xử lý/chay
   → done 2026-07-27: 👀 gắn ngay khi nhận event, giữ suốt quá trình, mỗi nhánh
     kết thúc mới gỡ và đóng bằng reaction riêng (✅ executed / 📌 tracked /
     ❓ chờ deadline / 🙈 ignored). Trước đó dùng ⏳ và luồng IGNORE im hoàn toàn
     nên nhìn không khác gì bot chết.